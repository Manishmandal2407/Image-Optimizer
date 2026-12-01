// Runs the (slow, processor-heavy) SSIM picture comparison away from the main program,
// so that several pictures can be compared at the same time without freezing the page.
import { parentPort } from "worker_threads";
import ssim from "ssim.js";

parentPort!.on("message", (m: { id: number; a: ArrayBuffer; b: ArrayBuffer; width: number; height: number }) => {
  try {
    const mk = (buf: ArrayBuffer) => ({ data: new Uint8ClampedArray(buf), width: m.width, height: m.height });
    const score = ssim(mk(m.a), mk(m.b), { ssim: "fast", downsample: false }).mssim;
    parentPort!.postMessage({ id: m.id, score });
  } catch (err) {
    parentPort!.postMessage({ id: m.id, error: err instanceof Error ? err.message : String(err) });
  }
});
