// Runs the (slow, processor-heavy) SSIM picture comparison away from the main program,
// so that several pictures can be compared at the same time without freezing the page.
import { parentPort } from "worker_threads";
import { meanSsimRgba } from "./ssimFast";

parentPort!.on("message", (m: { id: number; a: ArrayBuffer; b: ArrayBuffer; width: number; height: number }) => {
  try {
    const score = meanSsimRgba(new Uint8ClampedArray(m.a), new Uint8ClampedArray(m.b), m.width, m.height);
    parentPort!.postMessage({ id: m.id, score });
  } catch (err) {
    parentPort!.postMessage({ id: m.id, error: err instanceof Error ? err.message : String(err) });
  }
});
