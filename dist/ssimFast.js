"use strict";
// Same picture-similarity score (mean SSIM) as the "ssim.js" package gives with { ssim: "fast", downsample: false },
// but computed with plain number arrays and a fused loop, so it runs several times faster.
// Same steps as the package: grey conversion (integer version), an 11x11 Gaussian window (sigma 1.5),
// K1 = 0.01, K2 = 0.03, 8-bit; the score is the average over every window that fits inside the picture.
// Tests compare it with the package on many pairs (see qa/ssimfast.js).
Object.defineProperty(exports, "__esModule", { value: true });
exports.meanSsimRgba = meanSsimRgba;
const WIN = 11;
const HALF = 5;
function kernel() {
    const w = new Float64Array(WIN);
    let sum = 0;
    for (let i = 0; i < WIN; i++) {
        const x = Math.abs(i - HALF);
        w[i] = Math.exp(-(x * x) / (2 * 1.5 * 1.5)) / (1.5 * Math.sqrt(2 * Math.PI));
        sum += w[i];
    }
    for (let i = 0; i < WIN; i++)
        w[i] /= sum;
    return w;
}
function meanSsimRgba(a, b, width, height) {
    const n = width * height;
    const g1 = new Float64Array(n);
    const g2 = new Float64Array(n);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
        g1[i] = (77 * a[p] + 150 * a[p + 1] + 29 * a[p + 2] + 128) >> 8;
        g2[i] = (77 * b[p] + 150 * b[p + 1] + 29 * b[p + 2] + 128) >> 8;
    }
    const w = kernel();
    const vw = width - WIN + 1; // columns after the horizontal pass
    const vh = height - WIN + 1; // rows after the vertical pass
    if (vw <= 0 || vh <= 0)
        return NaN;
    // Horizontal pass for the five quantities: x, y, x*x, y*y, x*y
    const m1 = new Float64Array(height * vw);
    const m2 = new Float64Array(height * vw);
    const s11 = new Float64Array(height * vw);
    const s22 = new Float64Array(height * vw);
    const s12 = new Float64Array(height * vw);
    for (let y = 0; y < height; y++) {
        const row = y * width;
        const out = y * vw;
        for (let x = 0; x < vw; x++) {
            let a1 = 0, a2 = 0, a11 = 0, a22 = 0, a12 = 0;
            for (let k = 0; k < WIN; k++) {
                const p = g1[row + x + k];
                const q = g2[row + x + k];
                const wk = w[k];
                a1 += wk * p;
                a2 += wk * q;
                a11 += wk * p * p;
                a22 += wk * q * q;
                a12 += wk * p * q;
            }
            m1[out + x] = a1;
            m2[out + x] = a2;
            s11[out + x] = a11;
            s22[out + x] = a22;
            s12[out + x] = a12;
        }
    }
    const L = 255;
    const c1 = (0.01 * L) ** 2;
    const c2 = (0.03 * L) ** 2;
    let total = 0;
    for (let y = 0; y < vh; y++) {
        for (let x = 0; x < vw; x++) {
            let u1 = 0, u2 = 0, e11 = 0, e22 = 0, e12 = 0;
            for (let k = 0; k < WIN; k++) {
                const idx = (y + k) * vw + x;
                const wk = w[k];
                u1 += wk * m1[idx];
                u2 += wk * m2[idx];
                e11 += wk * s11[idx];
                e22 += wk * s22[idx];
                e12 += wk * s12[idx];
            }
            const u1Sq = u1 * u1;
            const u2Sq = u2 * u2;
            const u12 = u1 * u2;
            const sig1 = e11 - u1Sq;
            const sig2 = e22 - u2Sq;
            const sig12 = e12 - u12;
            total += ((2 * u12 + c1) * (2 * sig12 + c2)) / ((u1Sq + u2Sq + c1) * (sig1 + sig2 + c2));
        }
    }
    return total / (vw * vh);
}
