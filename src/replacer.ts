import fs from "fs";
import path from "path";
import sharp from "sharp";
import { Config } from "./config";
import { ImageRecord, Outcome } from "./state";
import { safeJoin } from "./paths";
import { log } from "./logger";
import { sha256 } from "./hash";
import { decodeFull, sameContent, sameGeometry } from "./decode";
import { assertNoAttention, checkRecoveryCapacity, ensureVaultCopy, performSwap } from "./swap";
import { isSelected, kindOf, notSelectedMessage } from "./shrink";

sharp.cache(false); // do not keep files locked on Windows

export { sha256 };

// ---------- USE SMALLER VERSION ----------

export async function useSmallerVersion(config: Config, img: ImageRecord): Promise<Outcome> {
  assertNoAttention(config); // an interrupted earlier job must be resolved first
  const original = safeJoin(config.imagesFolder, img.relativePath);
  const smaller = safeJoin(config.workFolder, img.relativePath);
  const vaultFile = safeJoin(config.vaultFolder, img.relativePath);

  // Checks before we touch anything.
  const s = img.smaller;
  if (!s) throw new Error("There is no smaller copy yet. Click Make smaller copies first.");
  if (img.outcome?.action === "replaced") throw new Error("This image was already replaced.");
  const kind = kindOf(img.relativePath);
  if (!isSelected(config, kind)) throw new Error(notSelectedMessage(kind));
  const lossless = s.lossless === true; // PNG copies are proven pixel-identical; JPEG copies are lossy
  if (!s.originalSha256 || !s.candidateSha256) {
    throw new Error("This copy was made by an older version and cannot be checked by fingerprint. Click Make smaller copies again.");
  }
  if (!fs.existsSync(original)) throw new Error("The original file disappeared since the scan. Click Scan again.");
  if (!fs.existsSync(smaller)) throw new Error("The smaller copy is missing. Click Make smaller copies again.");
  if (fs.statSync(original).size !== img.sizeBytes) throw new Error("The original file changed since the scan. Click Scan again.");
  if (fs.statSync(smaller).size !== s.sizeBytes) throw new Error("The smaller copy changed. Click Make smaller copies again.");

  // Fingerprints: the files must be exactly the ones that were checked when the copy was made.
  const originalHash = await sha256(original);
  if (originalHash !== s.originalSha256) throw new Error("The original changed since the smaller copy was made. Click Make smaller copies again.");
  const smallerHash = await sha256(smaller);
  if (smallerHash !== s.candidateSha256) throw new Error("The smaller copy changed since it was checked. Click Make smaller copies again.");

  // Full decode of BOTH files (a truncated or damaged file fails here), then compare.
  let dOriginal, dSmaller;
  try {
    dOriginal = await decodeFull(original);
  } catch (err) {
    throw new Error(`The original could not be fully read (${err instanceof Error ? err.message : err}). Nothing was changed.`);
  }
  try {
    dSmaller = await decodeFull(smaller);
  } catch (err) {
    throw new Error(`The smaller copy could not be fully read (${err instanceof Error ? err.message : err}). Not safe to use.`);
  }
  const problem = lossless ? sameContent(dOriginal, dSmaller) : sameGeometry(dOriginal, dSmaller);
  if (problem) throw new Error(`The smaller copy is not safe to use: ${problem}.`);

  // Disk space and recovery storage, before anything is touched.
  checkRecoveryCapacity(config, "replace", s.sizeBytes, img.sizeBytes);

  // a) Original into the vault, checked.
  await ensureVaultCopy(original, vaultFile, originalHash);
  log("  a) original is safe in the vault and checked");

  // b-d) Crash-safe swap with a recovery note, then a full re-read of the new file.
  const outcome = await performSwap({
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
      if ((await sha256(original)) !== smallerHash) throw new Error("the new file is not identical to the smaller copy");
      const now = await decodeFull(original);
      const bad = lossless ? sameContent(dOriginal, now) : sameGeometry(dOriginal, now);
      if (bad) throw new Error(bad);
    },
  });
  log("  b-d) smaller file swapped in and checked");
  return outcome;
}

// ---------- RESTORE ORIGINAL ----------

export async function restoreOriginal(config: Config, img: ImageRecord): Promise<Outcome> {
  assertNoAttention(config); // an interrupted earlier job must be resolved first
  const o = img.outcome;
  if (!o || o.action !== "replaced" || !o.originalSha256) {
    throw new Error("This image was not replaced by this app, so there is nothing to restore.");
  }
  const live = safeJoin(config.imagesFolder, img.relativePath);
  const vaultFile = safeJoin(config.vaultFolder, img.relativePath);

  if (!fs.existsSync(vaultFile)) throw new Error(`The vault copy is missing: ${vaultFile}`);
  // The vault copy must still be exactly the original we saved.
  if ((await sha256(vaultFile)) !== o.originalSha256) {
    throw new Error(`The vault copy does not match what was saved (SHA-256). Not restoring. File: ${vaultFile}`);
  }
  if (!fs.existsSync(live)) throw new Error(`The live file is missing. The original is safe in the vault: ${vaultFile}`);

  // Do not overwrite a file that someone changed after we replaced it: compare FINGERPRINTS, not sizes.
  const liveHash = await sha256(live);
  let expectedLive = o.replacedSha256;
  if (!expectedLive) {
    // older record without a fingerprint: only trust the smaller copy we still hold, if it matches exactly
    const work = safeJoin(config.workFolder, img.relativePath);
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
      if ((await sha256(live)) !== o.originalSha256) throw new Error("the restored file did not match the original");
    },
  });
  return { ...result, beforeBytes: o.afterBytes, afterBytes: fs.statSync(live).size };
}
