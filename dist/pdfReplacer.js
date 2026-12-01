"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.smallerPdfPath = smallerPdfPath;
exports.useSmallerPdf = useSmallerPdf;
exports.restorePdf = restorePdf;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const paths_1 = require("./paths");
const logger_1 = require("./logger");
const hash_1 = require("./hash");
const swap_1 = require("./swap");
const shrink_1 = require("./shrink");
const pdfCommon_1 = require("./pdfCommon");
// Open a PDF and return its page count. Throws a plain-words error if it cannot be opened.
async function pageCount(file) {
    const r = await (0, pdfCommon_1.openPdf)(file);
    if (!r.ok)
        throw new Error(r.reason);
    return r.doc.getPageCount();
}
// Where the smaller test copy of a PDF lives.
function smallerPdfPath(config, relativePath) {
    return (0, paths_1.safeJoin)(path_1.default.join(config.workFolder, "pdf"), relativePath);
}
// ---------- USE SMALLER VERSION (PDF) ----------
async function useSmallerPdf(config, doc) {
    (0, swap_1.assertNoAttention)(config); // an interrupted earlier job must be resolved first
    const original = (0, paths_1.safeJoin)(config.imagesFolder, doc.relativePath);
    const smaller = smallerPdfPath(config, doc.relativePath);
    const vaultFile = (0, paths_1.safeJoin)(config.vaultFolder, doc.relativePath);
    // Checks before we touch anything.
    if (!(0, shrink_1.isSelected)(config, "pdf"))
        throw new Error((0, shrink_1.notSelectedMessage)("pdf"));
    if (!doc.smaller)
        throw new Error("There is no smaller copy yet. Click Make smaller copy first.");
    if (doc.outcome?.action === "replaced")
        throw new Error("This PDF was already replaced.");
    if (!doc.smaller.candidateSha256)
        throw new Error("This copy was made by an older version and cannot be checked by fingerprint. Click Make again.");
    if (!fs_1.default.existsSync(original) || fs_1.default.statSync(original).size !== doc.sizeBytes) {
        throw new Error("The PDF changed or disappeared since the smaller copy was made. Click Make again.");
    }
    const originalHash = await (0, hash_1.sha256)(original);
    if (originalHash !== doc.smaller.originalSha256) {
        throw new Error("The PDF changed since the smaller copy was made. Click Make again.");
    }
    if (!fs_1.default.existsSync(smaller) || fs_1.default.statSync(smaller).size !== doc.smaller.sizeBytes) {
        throw new Error("The smaller copy is missing or changed. Click Make again.");
    }
    const smallerHash = await (0, hash_1.sha256)(smaller);
    if (smallerHash !== doc.smaller.candidateSha256)
        throw new Error("The smaller copy changed since it was checked. Click Make again.");
    const pages = await pageCount(original);
    if ((await pageCount(smaller)) !== pages)
        throw new Error("The smaller copy has a different number of pages. Not safe to use.");
    (0, swap_1.checkRecoveryCapacity)(config, "replace", doc.smaller.sizeBytes, doc.sizeBytes);
    await (0, swap_1.ensureVaultCopy)(original, vaultFile, originalHash);
    (0, logger_1.log)("  a) original PDF is safe in the vault and checked");
    const outcome = await (0, swap_1.performSwap)({
        op: "replace",
        kind: "pdf",
        config,
        relativePath: doc.relativePath,
        live: original,
        source: smaller,
        vaultFile,
        beforeSha: originalHash,
        afterSha: smallerHash,
        beforeBytes: doc.sizeBytes,
        afterBytes: doc.smaller.sizeBytes,
        verifyAfter: async () => {
            if ((await (0, hash_1.sha256)(original)) !== smallerHash)
                throw new Error("the new file is not identical to the smaller copy");
            if ((await pageCount(original)) !== pages)
                throw new Error("the new file has a different number of pages");
        },
    });
    (0, logger_1.log)("  b-d) smaller PDF swapped in and checked");
    return outcome;
}
// ---------- RESTORE ORIGINAL (PDF) ----------
async function restorePdf(config, doc) {
    (0, swap_1.assertNoAttention)(config); // an interrupted earlier job must be resolved first
    const o = doc.outcome;
    if (!o || o.action !== "replaced" || !o.originalSha256) {
        throw new Error("This PDF was not replaced by this app, so there is nothing to restore.");
    }
    const live = (0, paths_1.safeJoin)(config.imagesFolder, doc.relativePath);
    const vaultFile = (0, paths_1.safeJoin)(config.vaultFolder, doc.relativePath);
    if (!fs_1.default.existsSync(vaultFile))
        throw new Error(`The vault copy is missing: ${vaultFile}`);
    if ((await (0, hash_1.sha256)(vaultFile)) !== o.originalSha256) {
        throw new Error(`The vault copy does not match what was saved (SHA-256). Not restoring. File: ${vaultFile}`);
    }
    if (!fs_1.default.existsSync(live))
        throw new Error(`The live file is missing. The original is safe in the vault: ${vaultFile}`);
    const liveHash = await (0, hash_1.sha256)(live);
    let expectedLive = o.replacedSha256;
    if (!expectedLive) {
        const work = smallerPdfPath(config, doc.relativePath);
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
        kind: "pdf",
        config,
        relativePath: doc.relativePath,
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
            await pageCount(live); // must open as a PDF
        },
    });
    return { ...result, beforeBytes: o.afterBytes, afterBytes: fs_1.default.statSync(live).size };
}
