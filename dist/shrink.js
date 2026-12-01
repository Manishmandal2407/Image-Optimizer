"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.KIND_LABEL = void 0;
exports.getShrink = getShrink;
exports.setShrink = setShrink;
exports.isSelected = isSelected;
exports.kindOf = kindOf;
exports.notSelectedMessage = notSelectedMessage;
const path_1 = __importDefault(require("path"));
let current = null;
function getShrink(config) {
    if (!current) {
        const lossy = config.processing === "lossy";
        current = { png: true, jpeg: lossy, pdf: lossy };
    }
    return { ...current };
}
function setShrink(next) {
    current = { png: !!next.png, jpeg: !!next.jpeg, pdf: !!next.pdf };
}
function isSelected(config, kind) {
    return getShrink(config)[kind];
}
function kindOf(relativePath) {
    const ext = path_1.default.extname(relativePath).toLowerCase();
    if (ext === ".png")
        return "png";
    if (ext === ".pdf")
        return "pdf";
    return "jpeg"; // .jpg and .jpeg
}
exports.KIND_LABEL = { png: "PNG", jpeg: "JPEG", pdf: "PDF" };
function notSelectedMessage(kind) {
    return `${exports.KIND_LABEL[kind]} files are not ticked in "What to shrink". Tick them first.`;
}
