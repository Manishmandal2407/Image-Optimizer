"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sha256 = void 0;
exports.useSmallerVersion = useSmallerVersion;
exports.restoreOriginal = restoreOriginal;
const fs_1 = __importDefault(require("fs"));
const sharp_1 = __importDefault(require("sharp"));
const paths_1 = require("./paths");
const logger_1 = require("./logger");
const hash_1 = require("./hash");
Object.defineProperty(exports, "sha256", { enumerable: true, get: function () { return hash_1.sha256; } });
const decode_1 = require("./decode");
const swap_1 = require("./swap");
const shrink_1 = require("./shrink");
sharp_1.default.cache(false); // do not keep files locked on Windows
// ---------- USE SMALLER VERSION ----------
async function useSmallerVersion(config, img) {
    (0, swap_1.assertNoAttention)(config); // an interrupted earlier job must be resolved first
    const original = (0, paths_1.safeJoin)(config.imagesFolder, img.relativePath);
    const smaller = (0, paths_1.safeJoin)(config.workFolder, img.relativePath);
    const vaultFile = (0, paths_1.safeJoin)(config.vaultFolder, img.relativePath);
    // Checks before we touch anything.
    const s = img.smaller;
    if (!s)
        throw new Error("There is no smaller copy yet. Click Make smaller copies first.");
    if (img.outcome?.action === "replaced")
        throw new Error("This image was already replaced.");
    const kind = (0, shrink_1.kindOf)(img.relativePath);
    if (!(0, shrink_1.isSelected)(config, kind))
        throw new Error((0, shrink_1.notSelectedMessage)(kind));
    const lossless = s.lossless === true; // PNG copies are proven pixel-identical; JPEG copies are lossy
    if (!s.originalSha256 || !s.candidateSha256) {
        throw new Error("This copy was made by an older version and cannot be checked by fingerprint. Click Make smaller copies again.");
    }
    if (!fs_1.default.existsSync(original))
        throw new Error("The original file disappeared since the scan. Click Scan again.");
    if (!fs_1.default.existsSync(smaller))
        throw new Error("The smaller copy is missing. Click Make smaller copies again.");
    if (fs_1.default.statSync(original).size !== img.sizeBytes)
        throw new Error("The original file changed since the scan. Click Scan again.");
    if (fs_1.default.statSync(smaller).size !== s.sizeBytes)
        throw new Error("The smaller copy changed. Click Make smaller copies again.");
    // Fingerprints: the files must be exactly the ones that were checked when the copy was made.
    const originalHash = await (0, hash_1.sha256)(original);
    if (originalHash !== s.originalSha256)
        throw new Error("The original changed since the smaller copy was made. Click Make smaller copies again.");
    const smallerHash = await (0, hash_1.sha256)(smaller);
    if (smallerHash !== s.candidateSha256)
        throw new Error("The smaller copy changed since it was checked. Click Make smaller copies again.");
    // Full decode of BOTH files (a truncated or damaged file fails here), then compare.
    let dOriginal, dSmaller;
    try {
        dOriginal = await (0, decode_1.decodeFull)(original);
    }
    catch (err) {
        throw new Error(`The original could not be fully read (${err instanceof Error ? err.message : err}). Nothing was changed.`);
    }
    try {
        dSmaller = await (0, decode_1.decodeFull)(smaller);
    }
    catch (err) {
        throw new Error(`The smaller copy could not be fully read (${err instanceof Error ? err.message : err}). Not safe to use.`);
    }
    const problem = lossless ? (0, decode_1.sameContent)(dOriginal, dSmaller) : (0, decode_1.sameGeometry)(dOriginal, dSmaller);
    if (problem)
        throw new Error(`The smaller copy is not safe to use: ${problem}.`);
    // Disk space and recovery storage, before anything is touched.
    (0, swap_1.checkRecoveryCapacity)(config, "replace", s.sizeBytes, img.sizeBytes);
    // a) Original into the vault, checked.
    await (0, swap_1.ensureVaultCopy)(original, vaultFile, originalHash);
    (0, logger_1.log)("  a) original is safe in the vault and checked");
    // b-d) Crash-safe swap with a recovery note, then a full re-read of the new file.
    const outcome = await (0, swap_1.performSwap)({
        op: "replace",
        kind: "image",
        config,
        relativePath: img.relativePath,
        live: original,
        source: smaller,
        vaultFile,
        beforeSha: originalHash,
        afterSha: smallerHash,
        beforeBytes: img.sizeBytes,
        afterBytes: s.sizeBytes,
        verifyAfter: async () => {
            if ((await (0, hash_1.sha256)(original)) !== smallerHash)
                throw new Error("the new file is not identical to the smaller copy");
            const now = await (0, decode_1.decodeFull)(original);
            const bad = lossless ? (0, decode_1.sameContent)(dOriginal, now) : (0, decode_1.sameGeometry)(dOriginal, now);
            if (bad)
                throw new Error(bad);
        },
    });
    (0, logger_1.log)("  b-d) smaller file swapped in and checked");
    return outcome;
}
// ---------- RESTORE ORIGINAL ----------
async function restoreOriginal(config, img) {
    (0, swap_1.assertNoAttention)(config); // an interrupted earlier job must be resolved first
    const o = img.outcome;
    if (!o || o.action !== "replaced" || !o.originalSha256) {
        throw new Error("This image was not replaced by this app, so there is nothing to restore.");
    }
    const live = (0, paths_1.safeJoin)(config.imagesFolder, img.relativePath);
    const vaultFile = (0, paths_1.safeJoin)(config.vaultFolder, img.relativePath);
    if (!fs_1.default.existsSync(vaultFile))
        throw new Error(`The vault copy is missing: ${vaultFile}`);
    // The vault copy must still be exactly the original we saved.
    if ((await (0, hash_1.sha256)(vaultFile)) !== o.originalSha256) {
        throw new Error(`The vault copy does not match what was saved (SHA-256). Not restoring. File: ${vaultFile}`);
    }
    if (!fs_1.default.existsSync(live))
        throw new Error(`The live file is missing. The original is safe in the vault: ${vaultFile}`);
    // Do not overwrite a file that someone changed after we replaced it: compare FINGERPRINTS, not sizes.
    const liveHash = await (0, hash_1.sha256)(live);
    let expectedLive = o.replacedSha256;
    if (!expectedLive) {
        // older record without a fingerprint: only trust the smaller copy we still hold, if it matches exactly
        const work = (0, paths_1.safeJoin)(config.workFolder, img.relativePath);
        if (fs_1.default.existsSync(work))
            expectedLive = await (0, hash_1.sha256)(work);
    }
    if (!expectedLive || liveHash !== expectedLive) {
        throw new Error(`The file is not the one this app put there (it was changed after the replacement, or it cannot be verified), so it was NOT overwritten. ` +
            `The original is safe in the vault: ${vaultFile}`);
    }
    (0, swap_1.checkRecoveryCapacity)(config, "restore", o.beforeBytes, 0);
    const result = await (0, swap_1.performSwap)({
        op: "restore",
        kind: "image",
        config,
        relativePath: img.relativePath,
        live,
        source: vaultFile,
        vaultFile,
        beforeSha: expectedLive,
        afterSha: o.originalSha256,
        beforeBytes: o.afterBytes,
        afterBytes: o.beforeBytes,
        verifyAfter: async () => {
            if ((await (0, hash_1.sha256)(live)) !== o.originalSha256)
                throw new Error("the restored file did not match the original");
        },
    });
    return { ...result, beforeBytes: o.afterBytes, afterBytes: fs_1.default.statSync(live).size };
}
