"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
// Runs the (slow, processor-heavy) SSIM picture comparison away from the main program,
// so that several pictures can be compared at the same time without freezing the page.
const worker_threads_1 = require("worker_threads");
const ssim_js_1 = __importDefault(require("ssim.js"));
worker_threads_1.parentPort.on("message", (m) => {
    try {
        const mk = (buf) => ({ data: new Uint8ClampedArray(buf), width: m.width, height: m.height });
        const score = (0, ssim_js_1.default)(mk(m.a), mk(m.b), { ssim: "fast", downsample: false }).mssim;
        worker_threads_1.parentPort.postMessage({ id: m.id, score });
    }
    catch (err) {
        worker_threads_1.parentPort.postMessage({ id: m.id, error: err instanceof Error ? err.message : String(err) });
    }
});
