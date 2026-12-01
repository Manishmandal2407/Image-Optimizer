"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ssimAsync = ssimAsync;
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const worker_threads_1 = require("worker_threads");
const MAX_WORKERS = Math.max(1, Math.min(4, os_1.default.cpus().length - 1));
const slots = [];
const queue = [];
let nextId = 1;
function spawn() {
    const slot = { worker: new worker_threads_1.Worker(path_1.default.join(__dirname, "ssimWorker.js")), busy: null, id: 0 };
    slot.worker.unref();
    slot.worker.on("message", (m) => {
        const job = slot.busy;
        slot.busy = null;
        if (job)
            m.error !== undefined ? job.reject(new Error(m.error)) : job.resolve(m.score);
        pump();
    });
    slot.worker.on("error", (err) => {
        const job = slot.busy;
        slot.busy = null;
        slots.splice(slots.indexOf(slot), 1);
        if (job)
            job.reject(err);
        pump();
    });
    slots.push(slot);
    return slot;
}
function pump() {
    while (queue.length > 0) {
        let slot = slots.find((s) => !s.busy);
        if (!slot && slots.length < MAX_WORKERS)
            slot = spawn();
        if (!slot)
            return;
        const job = queue.shift();
        slot.busy = job;
        slot.id = nextId++;
        slot.worker.postMessage({ id: slot.id, a: job.a, b: job.b, width: job.width, height: job.height }, [job.a, job.b]);
    }
}
// Compare two RGBA pictures of the same size. Returns the mean SSIM (1 = identical).
function ssimAsync(a, b, width, height) {
    const copy = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    return new Promise((resolve, reject) => {
        queue.push({ a: copy(a), b: copy(b), width, height, resolve, reject });
        pump();
    });
}
