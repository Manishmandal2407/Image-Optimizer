"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.decodeFull = decodeFull;
exports.sameGeometry = sameGeometry;
exports.sameContent = sameContent;
const crypto_1 = __importDefault(require("crypto"));
const sharp_1 = __importDefault(require("sharp"));
sharp_1.default.cache(false);
const MAX_PIXELS = 150_000_000; // refuse to decode absurdly big images (memory)
async function decodeFull(file) {
    const open = () => (0, sharp_1.default)(file, { failOn: "warning" });
    const m = await open().metadata();
    if (!m.format || !m.width || !m.height)
        throw new Error("the file could not be opened as an image");
    if (m.width * m.height > MAX_PIXELS)
        throw new Error("the image is too large to check safely");
    const depth = m.depth === "ushort" ? "ushort" : "uchar";
    const { data, info } = await open()
        .raw({ depth })
        .toBuffer({ resolveWithObject: true }); // throws if the data is truncated or damaged
    if (info.width !== m.width || info.height !== m.height)
        throw new Error("the decoded size does not match the header");
    const sideways = (m.orientation ?? 1) >= 5;
    return {
        format: m.format,
        width: sideways ? m.height : m.width,
        height: sideways ? m.width : m.height,
        channels: m.channels ?? info.channels,
        depth: m.depth ?? "uchar",
        space: m.space ?? "",
        hasAlpha: !!m.hasAlpha,
        icc: m.icc ? crypto_1.default.createHash("sha256").update(m.icc).digest("hex") : "",
        pixelSha: crypto_1.default.createHash("sha256").update(data).digest("hex"),
    };
}
// Same type, size, bit depth, channels, colour space: the minimum for ANY replacement.
function sameGeometry(a, b) {
    if (a.format !== b.format)
        return `different file type (${a.format} vs ${b.format})`;
    if (a.width !== b.width || a.height !== b.height)
        return "different size in pixels";
    if (a.depth !== b.depth)
        return `different bit depth (${a.depth} vs ${b.depth})`;
    if (a.channels !== b.channels || a.hasAlpha !== b.hasAlpha)
        return "different colour channels";
    if (a.space !== b.space)
        return `different colour space (${a.space} vs ${b.space})`;
    if (a.icc !== b.icc)
        return "different colour profile";
    return null;
}
// Lossless: geometry AND every pixel value identical.
function sameContent(a, b) {
    return sameGeometry(a, b) ?? (a.pixelSha === b.pixelSha ? null : "the pixels are not identical");
}
