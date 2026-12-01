import fs from "fs";
import path from "path";
import { Config } from "./config";
import { DocRecord, Outcome } from "./state";
import { safeJoin } from "./paths";
import { log } from "./logger";
import { sha256 } from "./hash";
import { assertNoAttention, checkRecoveryCapacity, ensureVaultCopy, performSwap } from "./swap";
import { isSelected, notSelectedMessage } from "./shrink";
import { openPdf } from "./pdfCommon";

// Open a PDF and return its page count. Throws a plain-words error if it cannot be opened.
async function pageCount(file: string): Promise<number> {
  const r = await openPdf(file);
  if (!r.ok) throw new Error(r.reason);
  return r.doc.getPageCount();
}

// Where the smaller test copy of a PDF lives.
export function smallerPdfPath(config: Config, relativePath: string): string {
  return safeJoin(path.join(config.workFolder, "pdf"), relativePath);
}

// ---------- USE SMALLER VERSION (PDF) ----------

export async function useSmallerPdf(config: Config, doc: DocRecord): Promise<Outcome> {
  assertNoAttention(config); // an interrupted earlier job must be resolved first
  const original = safeJoin(config.imagesFolder, doc.relativePath);
  const smaller = smallerPdfPath(config, doc.relativePath);
  const vaultFile = safeJoin(config.vaultFolder, doc.relativePath);

  // Checks before we touch anything.
  if (!isSelected(config, "pdf")) throw new Error(notSelectedMessage("pdf"));
  if (!doc.smaller) throw new Error("There is no smaller copy yet. Click Make smaller copy first.");
  if (doc.outcome?.action === "replaced") throw new Error("This PDF was already replaced.");
  if (!doc.smaller.candidateSha256) throw new Error("This copy was made by an older version and cannot be checked by fingerprint. Click Make again.");
  if (!fs.existsSync(original) || fs.statSync(original).size !== doc.sizeBytes) {
    throw new Error("The PDF changed or disappeared since the smaller copy was made. Click Make again.");
  }
  const originalHash = await sha256(original);
  if (originalHash !== doc.smaller.originalSha256) {
    throw new Error("The PDF changed since the smaller copy was made. Click Make again.");
  }
  if (!fs.existsSync(smaller) || fs.statSync(smaller).size !== doc.smaller.sizeBytes) {
    throw new Error("The smaller copy is missing or changed. Click Make again.");
  }
  const smallerHash = await sha256(smaller);
  if (smallerHash !== doc.smaller.candidateSha256) throw new Error("The smaller copy changed since it was checked. Click Make again.");
  const pages = await pageCount(original);
  if ((await pageCount(smaller)) !== pages) throw new Error("The smaller copy has a different number of pages. Not safe to use.");

  checkRecoveryCapacity(config, "replace", doc.smaller.sizeBytes, doc.sizeBytes);
  await ensureVaultCopy(original, vaultFile, originalHash);
  log("  a) original PDF is safe in the vault and checked");

  const outcome = await performSwap({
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
      if ((await sha256(original)) !== smallerHash) throw new Error("the new file is not identical to the smaller copy");
      if ((await pageCount(original)) !== pages) throw new Error("the new file has a different number of pages");
    },
  });
  log("  b-d) smaller PDF swapped in and checked");
  return outcome;
}

// ---------- RESTORE ORIGINAL (PDF) ----------

export async function restorePdf(config: Config, doc: DocRecord): Promise<Outcome> {
  assertNoAttention(config); // an interrupted earlier job must be resolved first
  const o = doc.outcome;
  if (!o || o.action !== "replaced" || !o.originalSha256) {
    throw new Error("This PDF was not replaced by this app, so there is nothing to restore.");
  }
  const live = safeJoin(config.imagesFolder, doc.relativePath);
  const vaultFile = safeJoin(config.vaultFolder, doc.relativePath);

  if (!fs.existsSync(vaultFile)) throw new Error(`The vault copy is missing: ${vaultFile}`);
  if ((await sha256(vaultFile)) !== o.originalSha256) {
    throw new Error(`The vault copy does not match what was saved (SHA-256). Not restoring. File: ${vaultFile}`);
  }
  if (!fs.existsSync(live)) throw new Error(`The live file is missing. The original is safe in the vault: ${vaultFile}`);

  const liveHash = await sha256(live);
  let expectedLive = o.replacedSha256;
  if (!expectedLive) {
    const work = smallerPdfPath(config, doc.relativePath);
    if (fs.existsSync(work)) expectedLive = await sha256(work);
  }
  if (!expectedLive || liveHash !== expectedLive) {
    throw new Error(
      `The file is not the one this app put there (it was changed after the replacement, or it cannot be verified), so it was NOT overwritten. ` +
      `The original is safe in the vault: ${vaultFile}`
    );
  }

  checkRecoveryCapacity(config, "restore", o.beforeBytes, 0);
  const result = await performSwap({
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
      if ((await sha256(live)) !== o.originalSha256) throw new Error("the restored file did not match the original");
      await pageCount(live); // must open as a PDF
    },
  });
  return { ...result, beforeBytes: o.afterBytes, afterBytes: fs.statSync(live).size };
}
