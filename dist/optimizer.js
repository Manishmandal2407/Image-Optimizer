"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.NoSafeCopy = void 0;
exports.makeSmallerCopy = makeSmallerCopy;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const sharp_1 = __importDefault(require("sharp"));
const ssimPool_1 = require("./ssimPool");
const logger_1 = require("./logger");
const hash_1 = require("./hash");
const decode_1 = require("./decode");
// On Windows, sharp can keep files "locked" for a while. Turning its cache
// off means we can safely replace files later.
sharp_1.default.cache(false);
// JPEG quality from 1 to 100. Used ONLY when config.json says "processing": "lossy".
const JPEG_QUALITY = 85;
// To save memory, we compare the images at a reduced size: at most this many
// pixels on the longest side. Both images are shrunk in exactly the same way.
const COMPARE_MAX_SIDE = 1600;
// The file is fine, but no SAFE smaller copy can be made (not an error).
class NoSafeCopy extends Error {
}
exports.NoSafeCopy = NoSafeCopy;
// Read an image as raw pixels, so we can compare two images dot by dot (lossy mode only).
async function readPixels(file) {
    const { data, info } = await (0, sharp_1.default)(file, { failOn: "warning" })
        .rotate()
        .resize({ width: COMPARE_MAX_SIDE, height: COMPARE_MAX_SIDE, fit: "inside", withoutEnlargement: true })
        .toColourspace("srgb")
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
}
// Make a smaller copy of "originalFile" at "smallerFile" and check it.
// The original is only READ, never changed.
//  * PNG: always lossless. The copy must decode to exactly the same pixels, bit depth,
//    channels, colour space and profile, or it is thrown away.
//  * JPEG: only in "lossy" mode (JPEG cannot be recompressed without loss here).
async function makeSmallerCopy(originalFile, smallerFile, mode) {
    const isPng = path_1.default.extname(originalFile).toLowerCase() === ".png";
    if (!isPng && mode === "lossless") {
        throw new NoSafeCopy("JPEG files cannot be made smaller without losing detail, and lossy compression is switched off (config.json: processing).");
    }
    fs_1.default.mkdirSync(path_1.default.dirname(smallerFile), { recursive: true });
    const originalSha256 = await (0, hash_1.sha256)(originalFile);
    const dOriginal = await (0, decode_1.decodeFull)(originalFile).catch((err) => {
        throw new Error(`The original could not be fully read (${err instanceof Error ? err.message : err}). Left as it is.`);
    });
    const discard = () => fs_1.default.rmSync(smallerFile, { force: true });
    try {
        let pipeline = (0, sharp_1.default)(originalFile, { failOn: "warning" });
        pipeline = isPng
            ? (dOriginal.icc ? pipeline.keepIccProfile() : pipeline).png({ compressionLevel: 9 }) // PNG: no rotation; "keep" calls alter pixels when there is no profile, so only used when there is one
            : pipeline.rotate().keepIccProfile().jpeg({ quality: JPEG_QUALITY, mozjpeg: true }); // JPG: lossy
        await pipeline.toFile(smallerFile);
        (0, logger_1.log)(`  smaller copy written, now checking: ${path_1.default.basename(smallerFile)}`);
        const dSmaller = await (0, decode_1.decodeFull)(smallerFile).catch((err) => {
            throw new NoSafeCopy(`the smaller copy could not be read back (${err instanceof Error ? err.message : err})`);
        });
        const size = fs_1.default.statSync(smallerFile).size;
        let score = 1;
        if (isPng) {
            const bad = (0, decode_1.sameContent)(dOriginal, dSmaller);
            if (bad)
                throw new NoSafeCopy(`a smaller copy would not be identical (${bad}). Left as it is.`);
            if (size >= fs_1.default.statSync(originalFile).size)
                throw new NoSafeCopy("the PNG cannot be made smaller without loss.");
        }
        else {
            const bad = (0, decode_1.sameGeometry)(dOriginal, dSmaller);
            if (bad)
                throw new NoSafeCopy(`the smaller copy would have a ${bad}. Left as it is.`);
            const a = await readPixels(originalFile);
            const b = await readPixels(smallerFile);
            if (a.width !== b.width || a.height !== b.height)
                throw new Error("The smaller copy has a different size in pixels. Not safe to use.");
            score = Math.round((await (0, ssimPool_1.ssimAsync)(a.data, b.data, a.width, b.height)) * 10000) / 10000;
            (0, logger_1.log)(`  comparison done: SSIM ${score}`);
        }
        // The original must not have changed while we worked.
        if ((await (0, hash_1.sha256)(originalFile)) !== originalSha256)
            throw new Error("The original changed while the smaller copy was being made. Try again.");
        return {
            sizeBytes: size,
            ssim: score,
            lossless: isPng,
            originalSha256,
            candidateSha256: await (0, hash_1.sha256)(smallerFile),
        };
    }
    catch (err) {
        discard();
        throw err;
    }
}
