import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const sourceIcon = path.join(rootDir, 'public', 'icons', 'icon-512.png');
const resDir = path.join(rootDir, 'android', 'app', 'src', 'main', 'res');

if (!existsSync(sourceIcon)) {
  console.error(`Source icon not found: ${sourceIcon}`);
  process.exit(1);
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crcBuf]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(fileBuffer) {
  if (!fileBuffer.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('Invalid PNG signature');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks = [];
  while (offset < fileBuffer.length) {
    const length = fileBuffer.readUInt32BE(offset);
    const type = fileBuffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = fileBuffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) {
    throw new Error(
      `Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace})`,
    );
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const recon = Buffer.alloc(height * stride);

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * (stride + 1) + 1;
    const outStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const byte = raw[rowStart + x];
      const a = x >= bpp ? recon[outStart + x - bpp] : 0;
      const b = y > 0 ? recon[outStart - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[outStart - stride + x - bpp] : 0;
      let val = byte;
      if (filter === 1) val = (byte + a) & 0xff;
      else if (filter === 2) val = (byte + b) & 0xff;
      else if (filter === 3) val = (byte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (byte + paeth(a, b, c)) & 0xff;
      recon[outStart + x] = val;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < recon.length; i += bpp, j += 4) {
    rgba[j] = recon[i];
    rgba[j + 1] = recon[i + 1];
    rgba[j + 2] = recon[i + 2];
    rgba[j + 3] = bpp === 4 ? recon[i + 3] : 255;
  }
  return { width, height, rgba };
}

function encodePngRgba(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(
      raw,
      y * (stride + 1) + 1,
    );
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', deflateSync(raw, { level: 9 })),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function resizeBilinear(src, dstW, dstH) {
  const out = new Uint8Array(dstW * dstH * 4);
  const scaleX = src.width / dstW;
  const scaleY = src.height / dstH;
  for (let y = 0; y < dstH; y += 1) {
    const sy = (y + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(src.height - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(src.height - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < dstW; x += 1) {
      const sx = (x + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(src.width - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(src.width - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, sx - x0));

      const i00 = (y0 * src.width + x0) * 4;
      const i10 = (y0 * src.width + x1) * 4;
      const i01 = (y1 * src.width + x0) * 4;
      const i11 = (y1 * src.width + x1) * 4;
      const dstIdx = (y * dstW + x) * 4;

      for (let c = 0; c < 4; c += 1) {
        const top = src.rgba[i00 + c] * (1 - fx) + src.rgba[i10 + c] * fx;
        const bot = src.rgba[i01 + c] * (1 - fx) + src.rgba[i11 + c] * fx;
        out[dstIdx + c] = Math.round(top * (1 - fy) + bot * fy);
      }
    }
  }
  return { width: dstW, height: dstH, rgba: out };
}

function buildAdaptiveForeground(src, canvasSize) {
  // Android adaptive icon safe zone is central 66/108 (~61%) — place artwork at 72% centered on transparent bg
  const innerSize = Math.round(canvasSize * 0.72);
  const scaled = resizeBilinear(src, innerSize, innerSize);
  const out = new Uint8Array(canvasSize * canvasSize * 4);
  const pad = Math.floor((canvasSize - innerSize) / 2);
  for (let y = 0; y < innerSize; y += 1) {
    for (let x = 0; x < innerSize; x += 1) {
      const sIdx = (y * innerSize + x) * 4;
      const dIdx = ((y + pad) * canvasSize + (x + pad)) * 4;
      out[dIdx] = scaled.rgba[sIdx];
      out[dIdx + 1] = scaled.rgba[sIdx + 1];
      out[dIdx + 2] = scaled.rgba[sIdx + 2];
      out[dIdx + 3] = scaled.rgba[sIdx + 3];
    }
  }
  return { width: canvasSize, height: canvasSize, rgba: out };
}

function maskCircle(img) {
  const out = new Uint8Array(img.rgba);
  const cx = (img.width - 1) / 2;
  const cy = (img.height - 1) / 2;
  const r = img.width / 2;
  for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) {
      const dist = Math.hypot(x - cx, y - cy);
      const idx = (y * img.width + x) * 4;
      if (dist > r) {
        out[idx + 3] = 0;
      } else if (dist > r - 1) {
        out[idx + 3] = Math.round(out[idx + 3] * (r - dist));
      }
    }
  }
  return { width: img.width, height: img.height, rgba: out };
}

const srcPng = decodePng(readFileSync(sourceIcon));

const DENSITIES = [
  { name: 'mdpi', launcher: 48, adaptive: 108 },
  { name: 'hdpi', launcher: 72, adaptive: 162 },
  { name: 'xhdpi', launcher: 96, adaptive: 216 },
  { name: 'xxhdpi', launcher: 144, adaptive: 324 },
  { name: 'xxxhdpi', launcher: 192, adaptive: 432 },
];

for (const d of DENSITIES) {
  const dir = path.join(resDir, `mipmap-${d.name}`);
  mkdirSync(dir, { recursive: true });
  const launcher = resizeBilinear(srcPng, d.launcher, d.launcher);
  const round = maskCircle(launcher);
  const fg = buildAdaptiveForeground(srcPng, d.adaptive);

  writeFileSync(
    path.join(dir, 'ic_launcher.png'),
    encodePngRgba(launcher.width, launcher.height, launcher.rgba),
  );
  writeFileSync(
    path.join(dir, 'ic_launcher_round.png'),
    encodePngRgba(round.width, round.height, round.rgba),
  );
  writeFileSync(
    path.join(dir, 'ic_launcher_foreground.png'),
    encodePngRgba(fg.width, fg.height, fg.rgba),
  );
}

// Adaptive + Monochrome XML (Al-Mizan Petrol #0F5257)
const anydpiDir = path.join(resDir, 'mipmap-anydpi-v26');
const drawableDir = path.join(resDir, 'drawable');
const valuesDir = path.join(resDir, 'values');
mkdirSync(anydpiDir, { recursive: true });
mkdirSync(drawableDir, { recursive: true });
mkdirSync(valuesDir, { recursive: true });

writeFileSync(
  path.join(valuesDir, 'ic_launcher_background.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#0F5257</color>
</resources>
`,
);

// Clean Al-Mizan balance-beam monochrome vector for Android 13+ themed icons & status bar notification icon
const monoVector = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="M54,28c-1.66,0 -3,1.34 -3,3v5H35c-1.66,0 -3,1.34 -3,3s1.34,3 3,3h16v30H40c-1.66,0 -3,1.34 -3,3s1.34,3 3,3h28c1.66,0 3,-1.34 3,-3s-1.34,-3 -3,-3H57V42h16c1.66,0 3,-1.34 3,-3s-1.34,-3 -3,-3H57v-5C57,29.34 55.66,28 54,28z" />
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="M35,44l-8,14c0,4.42 3.58,8 8,8s8,-3.58 8,-8L35,44zM73,44l-8,14c0,4.42 3.58,8 8,8s8,-3.58 8,-8L73,44z" />
</vector>
`;
writeFileSync(path.join(drawableDir, 'ic_launcher_monochrome.xml'), monoVector);

const notifIconVector = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="M12,3a1,1 0 0,0 -1,1v2H5a1,1 0 0,0 0,2h6v11H7a1,1 0 0,0 0,2h10a1,1 0 0,0 0,-2h-4V8h6a1,1 0 0,0 0,-2h-6V4A1,1 0 0,0 12,3zM5.5,9L2.5,14.5a3,3 0 0,0 6,0L5.5,9zM18.5,9l-3,5.5a3,3 0 0,0 6,0L18.5,9z" />
</vector>
`;
writeFileSync(path.join(drawableDir, 'ic_stat_mohasba.xml'), notifIconVector);

const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
    <monochrome android:drawable="@drawable/ic_launcher_monochrome" />
</adaptive-icon>
`;
writeFileSync(path.join(anydpiDir, 'ic_launcher.xml'), adaptiveXml);
writeFileSync(path.join(anydpiDir, 'ic_launcher_round.xml'), adaptiveXml);

console.log(`Generated Android adaptive & monochrome icons in ${resDir}`);
