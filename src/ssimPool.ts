import os from "os";
import path from "path";
import { Worker } from "worker_threads";

type Job = { a: ArrayBuffer; b: ArrayBuffer; width: number; height: number; resolve: (n: number) => void; reject: (e: Error) => void };
type Slot = { worker: Worker; busy: Job | null; id: number };

const MAX_WORKERS = Math.max(1, Math.min(4, os.cpus().length - 1));
const slots: Slot[] = [];
const queue: Job[] = [];
let nextId = 1;

function spawn(): Slot {
  const slot: Slot = { worker: new Worker(path.join(__dirname, "ssimWorker.js")), busy: null, id: 0 };
  slot.worker.unref();
  slot.worker.on("message", (m: { id: number; score?: number; error?: string }) => {
    const job = slot.busy;
    slot.busy = null;
    if (job) m.error !== undefined ? job.reject(new Error(m.error)) : job.resolve(m.score as number);
    pump();
  });
  slot.worker.on("error", (err) => {
    const job = slot.busy;
    slot.busy = null;
    slots.splice(slots.indexOf(slot), 1);
    if (job) job.reject(err);
    pump();
  });
  slots.push(slot);
  return slot;
}

function pump() {
  while (queue.length > 0) {
    let slot = slots.find((s) => !s.busy);
    if (!slot && slots.length < MAX_WORKERS) slot = spawn();
    if (!slot) return;
    const job = queue.shift()!;
    slot.busy = job;
    slot.id = nextId++;
    slot.worker.postMessage({ id: slot.id, a: job.a, b: job.b, width: job.width, height: job.height }, [job.a, job.b]);
  }
}

// Compare two RGBA pictures of the same size. Returns the mean SSIM (1 = identical).
export function ssimAsync(a: Buffer, b: Buffer, width: number, height: number): Promise<number> {
  const copy = (buf: Buffer) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  return new Promise<number>((resolve, reject) => {
    queue.push({ a: copy(a), b: copy(b), width, height, resolve, reject });
    pump();
  });
}
