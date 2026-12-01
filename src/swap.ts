import fs from "fs";
import path from "path";
import crypto from "crypto";
import { Config } from "./config";
import { Outcome, loadState, saveState } from "./state";
import { safeJoin } from "./paths";
import { formatBytes } from "./format";
import { sha256 } from "./hash";
import { log } from "./logger";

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

export const MIN_RESERVE_BYTES = 256 * 1024 * 1024;


// ---------- disk space and recovery storage ----------

export function freeBytes(dir: string): number {
  const s = fs.statfsSync(dir);
  return Number(s.bavail) * Number(s.bsize);
}

function sameVolume(a: string, b: string): boolean {
  const sa = fs.statSync(a);
  const sb = fs.statSync(b);
  if (sa.dev !== 0 && sb.dev !== 0) return sa.dev === sb.dev;
  return path.parse(path.resolve(a)).root.toLowerCase() === path.parse(path.resolve(b)).root.toLowerCase();
}

// Refuse BEFORE any change if recovery would not be possible.
//  replace: vault must be on another drive with room for the original, live drive needs room for the new file
//  restore: live drive needs room for the original that is being put back
export function checkRecoveryCapacity(config: Config, op: "replace" | "restore", liveBytesNeeded: number, vaultBytesNeeded: number): void {
  const reserve = Math.max(config.reserveBytes ?? MIN_RESERVE_BYTES, 0);
  fs.mkdirSync(config.vaultFolder, { recursive: true });
  if (op === "replace" && !config.allowVaultOnSameVolume && sameVolume(config.imagesFolder, config.vaultFolder)) {
    throw new Error(
      "The vault is on the same drive as the images folder. Recovery needs separate storage: " +
      "point vaultFolder in config.json to another drive. Nothing was changed."
    );
  }
  const liveFree = freeBytes(config.imagesFolder);
  if (liveFree < liveBytesNeeded + reserve) {
    throw new Error(
      `Not enough free space on the images drive: ${formatBytes(liveFree)} free, ` +
      `${formatBytes(liveBytesNeeded + reserve)} needed (including a safety reserve of ${formatBytes(reserve)} kept for restoring). Nothing was changed.`
    );
  }
  if (op === "replace") {
    const vaultFree = freeBytes(config.vaultFolder);
    if (vaultFree < vaultBytesNeeded + reserve) {
      throw new Error(
        `Not enough free space in the vault: ${formatBytes(vaultFree)} free, ${formatBytes(vaultBytesNeeded + reserve)} needed. Nothing was changed.`
      );
    }
  }
}

// ---------- recovery notes (journal) ----------

export interface JournalEntry {
  id: string;
  op: "replace" | "restore";
  kind: "image" | "pdf";
  relativePath: string;
  live: string;          // full path of the live file
  vaultFile: string;
  beforeSha: string;     // what the live file must be before the swap
  afterSha: string;      // what the live file is after the swap
  tempFile: string;
  oldFile: string;
  startedAt: string;
  stage: "intent" | "vaulted" | "swapping" | "swapped" | "attention";
  outcome: Outcome;      // what to record when the swap is complete
  note?: string;
}

const journalDir = (config: Config) => path.join(config.vaultFolder, "_sso_journal");
const journalFile = (config: Config, id: string) => path.join(journalDir(config), `${id}.json`);

// Write the note and force it onto the disk (fsync) before returning.
function writeJournal(config: Config, e: JournalEntry): void {
  fs.mkdirSync(journalDir(config), { recursive: true });
  const target = journalFile(config, e.id);
  const temp = target + ".tmp";
  const fd = fs.openSync(temp, "w");
  try {
    fs.writeSync(fd, JSON.stringify(e));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, target);
}

export function clearJournal(config: Config, id: string | undefined): void {
  if (!id) return;
  try {
    fs.rmSync(journalFile(config, id), { force: true });
  } catch {
    log(`Could not remove the recovery note ${id} (harmless; it is checked again at the next start)`);
  }
}

function readJournals(config: Config): JournalEntry[] {
  const dir = journalDir(config);
  if (!fs.existsSync(dir)) return [];
  const out: JournalEntry[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")));
    } catch {
      log(`Unreadable recovery note ${name}: left in place for you to look at`);
    }
  }
  return out;
}

// Files that need a person to look at them. Replace and restore are blocked while this is not empty.
export function attentionList(config: Config): { id: string; relativePath: string; note: string; vaultFile: string }[] {
  return readJournals(config)
    .filter((e) => e.stage === "attention")
    .map((e) => ({ id: e.id, relativePath: e.relativePath, note: e.note ?? "", vaultFile: e.vaultFile }));
}
export function assertNoAttention(config: Config): void {
  const a = attentionList(config);
  if (a.length > 0) {
    throw new Error(
      `${a.length} file(s) need your attention after an interrupted job (first: ${a[0].relativePath}: ${a[0].note}). ` +
      `Nothing can be replaced or restored until that is resolved.`
    );
  }
}

// ---------- the swap ----------

class ConflictError extends Error {}

function unique(label: string): string {
  return `${label}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
}

async function swapIn(entry: JournalEntry, source: string, config: Config): Promise<void> {
  const { live, tempFile, oldFile } = entry;
  // 1. new file next to the live one, checked
  try {
    fs.copyFileSync(source, tempFile, fs.constants.COPYFILE_EXCL);
    if ((await sha256(tempFile)) !== entry.afterSha) throw new Error("the temporary copy did not match (SHA-256 check failed)");
  } catch (err) {
    fs.rmSync(tempFile, { force: true });
    throw err;
  }
  entry.stage = "swapping";
  writeJournal(config, entry);

  // 2. move the live file aside (atomic)
  try {
    fs.renameSync(live, oldFile);
  } catch {
    fs.rmSync(tempFile, { force: true });
    throw new Error("could not move the file aside. Is it open in another program (or being written by one)? Nothing was changed.");
  }

  // 3. it must be exactly what we checked
  try {
    const oldHash = await sha256(oldFile);
    if (oldHash !== entry.beforeSha) throw new ConflictError("the file was changed by another program while we worked");
  } catch (err) {
    // put it back, unless somebody already created a new file there (then keep both)
    if (!fs.existsSync(live)) fs.renameSync(oldFile, live);
    else log(`  conflict: kept both files, the earlier one is at ${oldFile}`);
    fs.rmSync(tempFile, { force: true });
    if (err instanceof ConflictError) throw new Error(`${err.message}. Your newer content was kept and nothing was replaced.`);
    throw err;
  }

  // 4. put the new file in place, never over something that appeared meanwhile
  try {
    try {
      fs.linkSync(tempFile, live); // fails with EEXIST if a file is there
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") throw e;
      // this drive cannot make links: fall back to a rename guarded by an existence check
      if (fs.existsSync(live)) throw Object.assign(new Error("exists"), { code: "EEXIST" });
      fs.renameSync(tempFile, live);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      // somebody wrote a new file at that name. Keep it, keep the old one beside it.
      fs.rmSync(tempFile, { force: true });
      throw new Error(`another program created a new file under the same name at the last moment. It was kept; the earlier file is at ${oldFile}. Nothing was lost.`);
    }
    // any other failure: go back
    if (!fs.existsSync(live)) fs.renameSync(oldFile, live);
    fs.rmSync(tempFile, { force: true });
    throw err;
  }
  fs.rmSync(tempFile, { force: true });
  entry.stage = "swapped";
  writeJournal(config, entry);
}

// Put the renamed-aside file back after a failed check. Only if the live file is still the file we installed.
async function rollback(entry: JournalEntry): Promise<void> {
  const liveHash = fs.existsSync(entry.live) ? await sha256(entry.live) : null;
  if (liveHash !== null && liveHash !== entry.afterSha) {
    throw new Error(`the file was changed again after the swap, so it was NOT rolled back. The earlier file is at ${entry.oldFile}`);
  }
  fs.renameSync(entry.oldFile, entry.live); // replaces the new file; no free space needed
}

export interface SwapRequest {
  op: "replace" | "restore";
  kind: "image" | "pdf";
  config: Config;
  relativePath: string;
  live: string;
  source: string;          // the file to install
  vaultFile: string;
  beforeSha: string;
  afterSha: string;
  beforeBytes: number;
  afterBytes: number;
  verifyAfter: () => Promise<void>; // reads the NEW live file fully; throws if anything is wrong
  extra?: Partial<Outcome>;
}

export async function performSwap(r: SwapRequest): Promise<Outcome> {
  const { config } = r;
  assertNoAttention(config);

  const id = unique(r.op);
  const entry: JournalEntry = {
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
      message:
        r.op === "replace"
          ? `Replaced with the smaller version. Saved ${formatBytes(r.beforeBytes - r.afterBytes)}. Original is in the vault.`
          : "Original restored from the vault and checked.",
      ...(r.op === "replace" ? { originalSha256: r.beforeSha, replacedSha256: r.afterSha } : {}),
      ...r.extra,
    },
  };
  entry.outcome.journalId = id;

  // The recovery note must be on disk BEFORE anything is touched. If it cannot be written, stop.
  try {
    writeJournal(config, entry);
  } catch (err) {
    throw new Error(`Could not write the recovery note to the vault (${err instanceof Error ? err.message : err}). Nothing was changed.`);
  }

  try {
    if (r.op === "replace") {
      entry.stage = "vaulted";
      writeJournal(config, entry);
    }
    await swapIn(entry, r.source, config);
    log(`  swap done (${r.op})`);
  } catch (err) {
    clearJournal(config, id); // nothing was changed (or everything was put back)
    throw err;
  }

  // verify the new live file completely; undo (by rename) if anything is wrong
  try {
    await r.verifyAfter();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    log(`  CHECK FAILED after swap (${reason}), going back`);
    try {
      await rollback(entry);
    } catch (rb) {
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
    fs.rmSync(entry.oldFile, { force: true });
  } catch {
    log(`  could not remove ${entry.oldFile} (harmless; delete it by hand)`);
  }
  return entry.outcome; // the caller saves it to state.json and then calls clearJournal
}

// ---------- vault copy ----------

// Make sure the vault holds a hash-checked copy of "original". Returns when it is safe to continue.
export async function ensureVaultCopy(original: string, vaultFile: string, originalHash: string): Promise<void> {
  fs.mkdirSync(path.dirname(vaultFile), { recursive: true });
  if (fs.existsSync(vaultFile)) {
    if ((await sha256(vaultFile)) !== originalHash) {
      throw new Error(
        `The vault already holds a different file at ${vaultFile}. It was NOT overwritten. ` +
        `Move or rename that vault file and try again.`
      );
    }
    log("  vault already has an identical copy, reusing it");
    return;
  }
  try {
    fs.copyFileSync(original, vaultFile, fs.constants.COPYFILE_EXCL);
    if ((await sha256(vaultFile)) !== originalHash) throw new Error("The vault copy did not match the original (SHA-256). Nothing was changed.");
  } catch (err) {
    fs.rmSync(vaultFile, { force: true }); // our own partial or bad copy
    throw err;
  }
}

// ---------- recovery after an interruption ----------

export interface ReconcileResult { fixed: string[]; attention: string[] }

// Run at start-up (and on demand). Looks at every recovery note that is still there and puts
// the file in a known good state. Never deletes anything that is not an exact, hash-checked duplicate.
export async function reconcileJournals(config: Config): Promise<ReconcileResult> {
  const result: ReconcileResult = { fixed: [], attention: [] };
  const entries = readJournals(config);
  if (entries.length === 0) return result;
  const state = loadState();
  let stateChanged = false;

  for (const e of entries) {
    if (e.stage === "attention") { result.attention.push(e.relativePath); continue; }
    const flag = (note: string) => {
      e.stage = "attention"; e.note = note; writeJournal(config, e);
      result.attention.push(e.relativePath);
      log(`RECOVERY NEEDS ATTENTION: ${e.relativePath}: ${note}`);
    };
    try {
      fs.rmSync(e.tempFile, { force: true });
      const liveHash = fs.existsSync(e.live) ? await sha256(e.live) : null;
      const hasOld = fs.existsSync(e.oldFile);
      const oldHash = hasOld ? await sha256(e.oldFile) : null;

      if (liveHash === e.afterSha) {
        // the swap finished: record it, and keep the renamed-aside file only if it is not the expected one
        const rec: any = (e.kind === "image" ? state.images : state.documents).find((x) => x.relativePath === e.relativePath);
        if (!rec) { flag("the swap finished but the file is not in the list any more. State could not be updated."); continue; }
        if (e.op === "replace" && !fs.existsSync(e.vaultFile)) { flag(`replaced, but the vault copy is missing: ${e.vaultFile}`); continue; }
        if (e.op === "replace" && (await sha256(e.vaultFile)) !== e.beforeSha) { flag(`replaced, but the vault copy does not match: ${e.vaultFile}`); continue; }
        rec.outcome = { ...e.outcome, message: e.outcome.message + " (recorded after an interruption)" };
        delete rec.outcome.journalId;
        rec.sizeBytes = e.outcome.afterBytes;
        stateChanged = true;
        if (hasOld) {
          if (oldHash === e.beforeSha) fs.rmSync(e.oldFile, { force: true });
          else { flag(`the file set aside has unexpected content, kept at ${e.oldFile}`); continue; }
        }
        saveState(state); stateChanged = false;
        clearJournal(config, e.id);
        result.fixed.push(e.relativePath);
        log(`Recovery: ${e.relativePath}: swap had finished, now recorded`);
      } else if (liveHash === e.beforeSha) {
        if (hasOld) {
          if (oldHash === e.beforeSha) fs.rmSync(e.oldFile, { force: true });
          else { flag(`the file set aside has unexpected content, kept at ${e.oldFile}`); continue; }
        }
        clearJournal(config, e.id);
        result.fixed.push(e.relativePath);
        log(`Recovery: ${e.relativePath}: nothing had been changed`);
      } else if (liveHash === null) {
        if (hasOld) {
          fs.renameSync(e.oldFile, e.live);
          if (oldHash === e.beforeSha) {
            clearJournal(config, e.id);
            result.fixed.push(e.relativePath);
            log(`Recovery: ${e.relativePath}: interrupted mid-swap, the earlier file was put back`);
          } else {
            flag(`the file was put back from the set-aside copy, but it was not the expected one; please check it`);
          }
        } else {
          flag(`the file is missing. The original is in the vault: ${e.vaultFile}`);
        }
      } else {
        flag(`the file has content we did not expect (changed by another program?). It was left as it is.${hasOld ? ` The earlier file is at ${e.oldFile}` : ""}`);
      }
    } catch (err) {
      flag(`recovery failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (stateChanged) saveState(state);
  return result;
}
