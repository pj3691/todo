/* ============================================================
   生成 Windows 打包图标与托盘图标（npm run icon）
   图形取自各页 <link rel="icon"> 里那枚品牌图标：圆角绿底(rx 9) +
   白色圆头折线勾，颜色 #1f7a4d。这里按同一份矢量定义做超采样光栅化，
   不引第三方图像库，也不另画一套美术，保证与网页页签上的图标完全一致。
   产物：build/icon.ico（16/24/32/48/64 走 DIB，128/256 走 PNG）与 tray.png(64)
   ============================================================ */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const GREEN = [31, 122, 77];
const WHITE = [255, 255, 255];
// 32 单位设计网格上的参数，与 favicon 完全一致
const BOX_HALF = 16;
const BOX_R = 9;
const CHECK = [
    [9, 16.5],
    [13.2, 20.7],
    [23.5, 10],
];
const CHECK_HALF = 1.5;

const segDist = (px, py, a, b) => {
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const wx = px - a[0];
    const wy = py - a[1];
    const len2 = vx * vx + vy * vy;
    let t = len2 ? (wx * vx + wy * vy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const dx = wx - vx * t;
    const dy = wy - vy * t;
    return Math.sqrt(dx * dx + dy * dy);
};

// 圆角矩形带符号距离（负为内）
const boxSDF = (x, y) => {
    const qx = Math.abs(x - BOX_HALF) - (BOX_HALF - BOX_R);
    const qy = Math.abs(y - BOX_HALF) - (BOX_HALF - BOX_R);
    const ax = Math.max(qx, 0);
    const ay = Math.max(qy, 0);
    return Math.min(Math.max(qx, qy), 0) + Math.hypot(ax, ay) - BOX_R;
};

const checkDist = (x, y) =>
    Math.min(segDist(x, y, CHECK[0], CHECK[1]), segDist(x, y, CHECK[1], CHECK[2]));

/** 超采样光栅化，返回 size*size 的 RGBA */
function render(size) {
    const ss = size >= 128 ? 3 : 4;
    const rgba = Buffer.alloc(size * size * 4);
    const scale = 32 / size;
    for (let py = 0; py < size; py++) {
        for (let px = 0; px < size; px++) {
            let inBox = 0;
            let inCheck = 0;
            for (let sy = 0; sy < ss; sy++) {
                for (let sx = 0; sx < ss; sx++) {
                    const ux = (px + (sx + 0.5) / ss) * scale;
                    const uy = (py + (sy + 0.5) / ss) * scale;
                    if (boxSDF(ux, uy) <= 0) {
                        inBox++;
                        if (checkDist(ux, uy) <= CHECK_HALF) inCheck++;
                    }
                }
            }
            const total = ss * ss;
            const aBox = inBox / total;
            const aCheck = inCheck / total;
            const i = (py * size + px) * 4;
            // 勾叠在绿底上，按覆盖度加权，边缘自然出抗锯齿
            const r = WHITE[0] * aCheck + GREEN[0] * (aBox - aCheck);
            const g = WHITE[1] * aCheck + GREEN[1] * (aBox - aCheck);
            const b = WHITE[2] * aCheck + GREEN[2] * (aBox - aCheck);
            rgba[i] = Math.round(Math.min(255, Math.max(0, r)));
            rgba[i + 1] = Math.round(Math.min(255, Math.max(0, g)));
            rgba[i + 2] = Math.round(Math.min(255, Math.max(0, b)));
            rgba[i + 3] = Math.round(255 * aBox);
        }
    }
    return rgba;
}

/* ---------- PNG ---------- */
const CRC_TABLE = (() => {
    const t = [];
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();
function crc32(buf) {
    let c = 0xffffffff;
    for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
}
function encodePng(rgba, width, height) {
    const w = width;
    const h = height === undefined ? width : height;
    const stride = w * 4;
    const raw = Buffer.alloc((stride + 1) * h);
    for (let y = 0; y < h; y++) {
        raw[y * (stride + 1)] = 0; // filter: none
        rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", ihdr),
        chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
        chunk("IEND", Buffer.alloc(0)),
    ]);
}

/* ---------- ICO ---------- */
/** 小尺寸走传统 DIB：BITMAPINFOHEADER(高为 2 倍) + BGRA 自底向上 + 全 0 AND 掩码 */
function encodeDib(rgba, size) {
    const header = Buffer.alloc(40);
    header.writeUInt32LE(40, 0);
    header.writeInt32LE(size, 4);
    header.writeInt32LE(size * 2, 8);
    header.writeUInt16LE(1, 12);
    header.writeUInt16LE(32, 14);
    const maskRow = Math.ceil(size / 32) * 4;
    const mask = Buffer.alloc(maskRow * size); // 全 0：不额外抠图，直接用 alpha
    header.writeUInt32LE(size * size * 4 + mask.length, 20);
    const pixels = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const s = ((size - 1 - y) * size + x) * 4;
            const d = (y * size + x) * 4;
            pixels[s] = rgba[d + 2];
            pixels[s + 1] = rgba[d + 1];
            pixels[s + 2] = rgba[d];
            pixels[s + 3] = rgba[d + 3];
        }
    }
    return Buffer.concat([header, pixels, mask]);
}

function buildIco(entries) {
    const dir = Buffer.alloc(6);
    dir.writeUInt16LE(0, 0);
    dir.writeUInt16LE(1, 2); // 类型 1 = icon
    dir.writeUInt16LE(entries.length, 4);
    let offset = 6 + entries.length * 16;
    const heads = [];
    const bodies = [];
    for (const e of entries) {
        const h = Buffer.alloc(16);
        // 256 在目录里按规范写成 0x00
        h[0] = e.size === 256 ? 0 : e.size;
        h[1] = e.size === 256 ? 0 : e.size;
        h.writeUInt16LE(1, 4); // planes
        h.writeUInt16LE(32, 6); // bpp
        h.writeUInt32LE(e.data.length, 8);
        h.writeUInt32LE(offset, 12);
        heads.push(h);
        bodies.push(e.data);
        offset += e.data.length;
    }
    return Buffer.concat([dir, ...heads, ...bodies]);
}

const outDir = path.join(__dirname, "build");
fs.mkdirSync(outDir, { recursive: true });

const sizes = [16, 24, 32, 48, 64, 128, 256];
const entries = sizes.map((size) => {
    const rgba = render(size);
    return {
        size,
        data: size >= 128 ? encodePng(rgba, size) : encodeDib(rgba, size),
    };
});
const ico = buildIco(entries);
fs.writeFileSync(path.join(outDir, "icon.ico"), ico);
console.log(`build/icon.ico: ${ico.length}B, sizes=${sizes.join("/")}`);

// 托盘与窗口图标用同一图形，64 档在标题栏 16px 与任务栏 24px 下都不发糊
fs.writeFileSync(path.join(__dirname, "tray.png"), encodePng(render(64), 64));
console.log("tray.png: 64x64");
