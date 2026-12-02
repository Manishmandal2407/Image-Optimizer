"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// Runs the (slow, processor-heavy) SSIM picture comparison away from the main program,
// so that several pictures can be compared at the same time without freezing the page.
const worker_threads_1 = require("worker_threads");
const ssimFast_1 = require("./ssimFast");
worker_threads_1.parentPort.on("message", (m) => {
    try {
        const score = (0, ssimFast_1.meanSsimRgba)(new Uint8ClampedArray(m.a), new Uint8ClampedArray(m.b), m.width, m.height);
        worker_threads_1.parentPort.postMessage({ id: m.id, score });
    }
    catch (err) {
        worker_threads_1.parentPort.postMessage({ id: m.id, error: err instanceof Error ? err.message : String(err) });
    }
});
