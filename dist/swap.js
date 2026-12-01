"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.MIN_RESERVE_BYTES = void 0;
exports.freeBytes = freeBytes;
exports.checkRecoveryCapacity = checkRecoveryCapacity;
exports.clearJournal = clearJournal;
exports.attentionList = attentionList;
exports.assertNoAttention = assertNoAttention;
exports.performSwap = performSwap;
exports.ensureVaultCopy = ensureVaultCopy;
exports.reconcileJournals = reconcileJournals;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = __importDefault(require("crypto"));
const state_1 = require("./state");
const format_1 = require("./format");
const hash_1 = require("./hash");
const logger_1 = require("./logger");
// ============================================================================
// THE ONLY CODE THAT CHANGES A LIVE FILE.
//
//  * Before anything is changed, a "recovery note" (journal) is written to the VAULT
//    drive and flushed to disk. If the program or the PC stops at any moment, the
//    next start reads the notes and puts every file in a known good state.
//  * The live file is never overwritten in place and never copied over:
//      1. the new file is copied next to it under a temporary name and checked
//      2. the live file is RENAMED aside (one atomic step; fails if a program has it open)
//      3. the renamed file is hashed: if it is not exactly the file we checked, somebody
//         changed it in the meantime, so we put it back and stop (no change is lost)
//      4. the new file is linked into place; if somebody created a file there meanwhile,
//         that file is kept and we stop (no change is lost)
//      5. only after the new file is verified is the renamed-aside file deleted
//    Going back (rollback) is a rename, so it needs NO free disk space.
// ============================================================================
exports.MIN_RESERVE_BYTES = 256 * 1024 * 1024;
// ---------- disk space and recovery storage ----------
function freeBytes(dir) {
    const s = fs_1.default.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
}
function sameVolume(a, b) {
    const sa = fs_1.default.statSync(a);
    const sb = fs_1.default.statSync(b);
    if (sa.dev !== 0 && sb.dev !== 0)
        return sa.dev === sb.dev;
    return path_1.default.parse(path_1.default.resolve(a)).root.toLowerCase() === path_1.default.parse(path_1.default.resolve(b)).root.toLowerCase();
}
// Refuse BEFORE any change if recovery would not be possible.
//  replace: vault must be on another drive with room for the original, live drive needs room for the new file
//  restore: live drive needs room for the original that is being put back
function checkRecoveryCapacity(config, op, liveBytesNeeded, vaultBytesNeeded) {
    const reserve = Math.max(config.reserveBytes ?? exports.MIN_RESERVE_BYTES, 0);
    fs_1.default.mkdirSync(config.vaultFolder, { recursive: true });
    if (op === "replace" && !config.allowVaultOnSameVolume && sameVolume(config.imagesFolder, config.vaultFolder)) {
        throw new Error("The vault is on the same drive as the images folder. Recovery needs separate storage: " +
            "point vaultFolder in config.json to another drive. Nothing was changed.");
    }
    const liveFree = freeBytes(config.imagesFolder);
    if (liveFree < liveBytesNeeded + reserve) {
        throw new Error(`Not enough free space on the images drive: ${(0, format_1.formatBytes)(liveFree)} free, ` +
            `${(0, format_1.formatBytes)(liveBytesNeeded + reserve)} needed (including a safety reserve of ${(0, format_1.formatBytes)(reserve)} kept for restoring). Nothing was changed.`);
    }
    if (op === "replace") {
        const vaultFree = freeBytes(config.vaultFolder);
        if (vaultFree < vaultBytesNeeded + reserve) {
            throw new Error(`Not enough free space in the vault: ${(0, format_1.formatBytes)(vaultFree)} free, ${(0, format_1.formatBytes)(vaultBytesNeeded + reserve)} needed. Nothing was changed.`);
        }
    }
}
const journalDir = (config) => path_1.default.join(config.vaultFolder, "_sso_journal");
const journalFile = (config, id) => path_1.default.join(journalDir(config), `${id}.json`);
// Write the note and force it onto the disk (fsync) before returning.
function writeJournal(config, e) {
    fs_1.default.mkdirSync(journalDir(config), { recursive: true });
    const target = journalFile(config, e.id);
    const temp = target + ".tmp";
    const fd = fs_1.default.openSync(temp, "w");
    try {
        fs_1.default.writeSync(fd, JSON.stringify(e));
        fs_1.default.fsyncSync(fd);
    }
    finally {
        fs_1.default.closeSync(fd);
    }
    fs_1.default.renameSync(temp, target);
}
function clearJournal(config, id) {
    if (!id)
        return;
    try {
        fs_1.default.rmSync(journalFile(config, id), { force: true });
    }
    catch {
        (0, logger_1.log)(`Could not remove the recovery note ${id} (harmless; it is checked again at the next start)`);
    }
}
function readJournals(config) {
    const dir = journalDir(config);
    if (!fs_1.default.existsSync(dir))
        return [];
    const out = [];
    for (const name of fs_1.default.readdirSync(dir)) {
        if (!name.endsWith(".json"))
            continue;
        try {
            out.push(JSON.parse(fs_1.default.readFileSync(path_1.default.join(dir, name), "utf8")));
        }
        catch {
            (0, logger_1.log)(`Unreadable recovery note ${name}: left in place for you to look at`);
        }
    }
    return out;
}
// Files that need a person to look at them. Replace and restore are blocked while this is not empty.
function attentionList(config) {
    return readJournals(config)
        .filter((e) => e.stage === "attention")
        .map((e) => ({ id: e.id, relativePath: e.relativePath, note: e.note ?? "", vaultFile: e.vaultFile }));
}
function assertNoAttention(config) {
    const a = attentionList(config);
    if (a.length > 0) {
        throw new Error(`${a.length} file(s) need your attention after an interrupted job (first: ${a[0].relativePath}: ${a[0].note}). ` +
            `Nothing can be replaced or restored until that is resolved.`);
    }
}
// ---------- the swap ----------
class ConflictError extends Error {
}
function unique(label) {
    return `${label}-${Date.now()}-${crypto_1.default.randomBytes(3).toString("hex")}`;
}
async function swapIn(entry, source, config) {
    const { live, tempFile, oldFile } = entry;
    // 1. new file next to the live one, checked
    try {
        fs_1.default.copyFileSync(source, tempFile, fs_1.default.constants.COPYFILE_EXCL);
        if ((await (0, hash_1.sha256)(tempFile)) !== entry.afterSha)
            throw new Error("the temporary copy did not match (SHA-256 check failed)");
    }
    catch (err) {
        fs_1.default.rmSync(tempFile, { force: true });
        throw err;
    }
    entry.stage = "swapping";
    writeJournal(config, entry);
    // 2. move the live file aside (atomic)
    try {
        fs_1.default.renameSync(live, oldFile);
    }
    catch {
        fs_1.default.rmSync(tempFile, { force: true });
        throw new Error("could not move the file aside. Is it open in another program (or being written by one)? Nothing was changed.");
    }
    // 3. it must be exactly what we checked
    try {
        const oldHash = await (0, hash_1.sha256)(oldFile);
        if (oldHash !== entry.beforeSha)
            throw new ConflictError("the file was changed by another program while we worked");
    }
    catch (err) {
        // put it back, unless somebody already created a new file there (then keep both)
        if (!fs_1.default.existsSync(live))
            fs_1.default.renameSync(oldFile, live);
        else
            (0, logger_1.log)(`  conflict: kept both files, the earlier one is at ${oldFile}`);
        fs_1.default.rmSync(tempFile, { force: true });
        if (err instanceof ConflictError)
            throw new Error(`${err.message}. Your newer content was kept and nothing was replaced.`);
        throw err;
    }
    // 4. put the new file in place, never over something that appeared meanwhile
    try {
        try {
            fs_1.default.linkSync(tempFile, live); // fails with EEXIST if a file is there
        }
        catch (e) {
            if (e.code === "EEXIST")
                throw e;
            // this drive cannot make links: fall back to a rename guarded by an existence check
            if (fs_1.default.existsSync(live))
                throw Object.assign(new Error("exists"), { code: "EEXIST" });
            fs_1.default.renameSync(tempFile, live);
        }
    }
    catch (err) {
        if (err.code === "EEXIST") {
            // somebody wrote a new file at that name. Keep it, keep the old one beside it.
            fs_1.default.rmSync(tempFile, { force: true });
            throw new Error(`another program created a new file under the same name at the last moment. It was kept; the earlier file is at ${oldFile}. Nothing was lost.`);
        }
        // any other failure: go back
        if (!fs_1.default.existsSync(live))
            fs_1.default.renameSync(oldFile, live);
        fs_1.default.rmSync(tempFile, { force: true });
        throw err;
    }
    fs_1.default.rmSync(tempFile, { force: true });
    entry.stage = "swapped";
    writeJournal(config, entry);
}
// Put the renamed-aside file back after a failed check. Only if the live file is still the file we installed.
async function rollback(entry) {
    const liveHash = fs_1.default.existsSync(entry.live) ? await (0, hash_1.sha256)(entry.live) : null;
    if (liveHash !== null && liveHash !== entry.afterSha) {
        throw new Error(`the file was changed again after the swap, so it was NOT rolled back. The earlier file is at ${entry.oldFile}`);
    }
    fs_1.default.renameSync(entry.oldFile, entry.live); // replaces the new file; no free space needed
}
async function performSwap(r) {
    const { config } = r;
    assertNoAttention(config);
    const id = unique(r.op);
    const entry = {
        id, op: r.op, kind: r.kind, relativePath: r.relativePath, live: r.live, vaultFile: r.vaultFile,
        beforeSha: r.beforeSha, afterSha: r.afterSha,
        tempFile: `${r.live}.sso-new-${id}.tmp`,
        oldFile: `${r.live}.sso-old-${id}.tmp`,
        startedAt: new Date().toISOString(),
        stage: "intent",
        outcome: {
            action: r.op === "replace" ? "replaced" : "restored",
            at: new Date().toISOString(),
            beforeBytes: r.beforeBytes,
            afterBytes: r.afterBytes,
            message: r.op === "replace"
                ? `Replaced with the smaller version. Saved ${(0, format_1.formatBytes)(r.beforeBytes - r.afterBytes)}. Original is in the vault.`
                : "Original restored from the vault and checked.",
            ...(r.op === "replace" ? { originalSha256: r.beforeSha, replacedSha256: r.afterSha } : {}),
            ...r.extra,
        },
    };
    entry.outcome.journalId = id;
    // The recovery note must be on disk BEFORE anything is touched. If it cannot be written, stop.
    try {
        writeJournal(config, entry);
    }
    catch (err) {
        throw new Error(`Could not write the recovery note to the vault (${err instanceof Error ? err.message : err}). Nothing was changed.`);
    }
    try {
        if (r.op === "replace") {
            entry.stage = "vaulted";
            writeJournal(config, entry);
        }
        await swapIn(entry, r.source, config);
        (0, logger_1.log)(`  swap done (${r.op})`);
    }
    catch (err) {
        clearJournal(config, id); // nothing was changed (or everything was put back)
        throw err;
    }
    // verify the new live file completely; undo (by rename) if anything is wrong
    try {
        await r.verifyAfter();
    }
    catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        (0, logger_1.log)(`  CHECK FAILED after swap (${reason}), going back`);
        try {
            await rollback(entry);
        }
        catch (rb) {
            entry.stage = "attention";
            entry.note = `check failed (${reason}) and going back failed (${rb instanceof Error ? rb.message : rb}). Original is in the vault: ${r.vaultFile}`;
            writeJournal(config, entry);
            throw new Error(entry.note);
        }
        clearJournal(config, id);
        throw new Error(`The new file failed its check (${reason}). The earlier file was put back.`);
    }
    // The earlier file is safely in the vault (replace) or is the exact file we hashed (restore): remove the renamed-aside copy.
    try {
        fs_1.default.rmSync(entry.oldFile, { force: true });
    }
    catch {
        (0, logger_1.log)(`  could not remove ${entry.oldFile} (harmless; delete it by hand)`);
    }
    return entry.outcome; // the caller saves it to state.json and then calls clearJournal
}
// ---------- vault copy ----------
// Make sure the vault holds a hash-checked copy of "original". Returns when it is safe to continue.
async function ensureVaultCopy(original, vaultFile, originalHash) {
    fs_1.default.mkdirSync(path_1.default.dirname(vaultFile), { recursive: true });
    if (fs_1.default.existsSync(vaultFile)) {
        if ((await (0, hash_1.sha256)(vaultFile)) !== originalHash) {
            throw new Error(`The vault already holds a different file at ${vaultFile}. It was NOT overwritten. ` +
                `Move or rename that vault file and try again.`);
        }
        (0, logger_1.log)("  vault already has an identical copy, reusing it");
        return;
    }
    try {
        fs_1.default.copyFileSync(original, vaultFile, fs_1.default.constants.COPYFILE_EXCL);
        if ((await (0, hash_1.sha256)(vaultFile)) !== originalHash)
            throw new Error("The vault copy did not match the original (SHA-256). Nothing was changed.");
    }
    catch (err) {
        fs_1.default.rmSync(vaultFile, { force: true }); // our own partial or bad copy
        throw err;
    }
}
// Run at start-up (and on demand). Looks at every recovery note that is still there and puts
// the file in a known good state. Never deletes anything that is not an exact, hash-checked duplicate.
async function reconcileJournals(config) {
    const result = { fixed: [], attention: [] };
    const entries = readJournals(config);
    if (entries.length === 0)
        return result;
    const state = (0, state_1.loadState)();
    let stateChanged = false;
    for (const e of entries) {
        if (e.stage === "attention") {
            result.attention.push(e.relativePath);
            continue;
        }
        const flag = (note) => {
            e.stage = "attention";
            e.note = note;
            writeJournal(config, e);
            result.attention.push(e.relativePath);
            (0, logger_1.log)(`RECOVERY NEEDS ATTENTION: ${e.relativePath}: ${note}`);
        };
        try {
            fs_1.default.rmSync(e.tempFile, { force: true });
            const liveHash = fs_1.default.existsSync(e.live) ? await (0, hash_1.sha256)(e.live) : null;
            const hasOld = fs_1.default.existsSync(e.oldFile);
            const oldHash = hasOld ? await (0, hash_1.sha256)(e.oldFile) : null;
            if (liveHash === e.afterSha) {
                // the swap finished: record it, and keep the renamed-aside file only if it is not the expected one
                const rec = (e.kind === "image" ? state.images : state.documents).find((x) => x.relativePath === e.relativePath);
                if (!rec) {
                    flag("the swap finished but the file is not in the list any more. State could not be updated.");
                    continue;
                }
                if (e.op === "replace" && !fs_1.default.existsSync(e.vaultFile)) {
                    flag(`replaced, but the vault copy is missing: ${e.vaultFile}`);
                    continue;
                }
                if (e.op === "replace" && (await (0, hash_1.sha256)(e.vaultFile)) !== e.beforeSha) {
                    flag(`replaced, but the vault copy does not match: ${e.vaultFile}`);
                    continue;
                }
                rec.outcome = { ...e.outcome, message: e.outcome.message + " (recorded after an interruption)" };
                delete rec.outcome.journalId;
                rec.sizeBytes = e.outcome.afterBytes;
                stateChanged = true;
                if (hasOld) {
                    if (oldHash === e.beforeSha)
                        fs_1.default.rmSync(e.oldFile, { force: true });
                    else {
                        flag(`the file set aside has unexpected content, kept at ${e.oldFile}`);
                        continue;
                    }
                }
                (0, state_1.saveState)(state);
                stateChanged = false;
                clearJournal(config, e.id);
                result.fixed.push(e.relativePath);
                (0, logger_1.log)(`Recovery: ${e.relativePath}: swap had finished, now recorded`);
            }
            else if (liveHash === e.beforeSha) {
                if (hasOld) {
                    if (oldHash === e.beforeSha)
                        fs_1.default.rmSync(e.oldFile, { force: true });
                    else {
                        flag(`the file set aside has unexpected content, kept at ${e.oldFile}`);
                        continue;
                    }
                }
                clearJournal(config, e.id);
                result.fixed.push(e.relativePath);
                (0, logger_1.log)(`Recovery: ${e.relativePath}: nothing had been changed`);
            }
            else if (liveHash === null) {
                if (hasOld) {
                    fs_1.default.renameSync(e.oldFile, e.live);
                    if (oldHash === e.beforeSha) {
                        clearJournal(config, e.id);
                        result.fixed.push(e.relativePath);
                        (0, logger_1.log)(`Recovery: ${e.relativePath}: interrupted mid-swap, the earlier file was put back`);
                    }
                    else {
                        flag(`the file was put back from the set-aside copy, but it was not the expected one; please check it`);
                    }
                }
                else {
                    flag(`the file is missing. The original is in the vault: ${e.vaultFile}`);
                }
            }
            else {
                flag(`the file has content we did not expect (changed by another program?). It was left as it is.${hasOld ? ` The earlier file is at ${e.oldFile}` : ""}`);
            }
        }
        catch (err) {
            flag(`recovery failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    if (stateChanged)
        (0, state_1.saveState)(state);
    return result;
}
