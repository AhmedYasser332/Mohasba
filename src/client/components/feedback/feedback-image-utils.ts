'use client';

export interface AttachedFeedbackImage {
  id: string;
  blob: Blob;
  previewUrl: string;
  sizeBytes: number;
  name: string;
}

const MAX_LONG_EDGE_PX = 1600;
const MAX_COMPRESSED_BYTES = Math.floor(1.2 * 1024 * 1024);

async function decodeToDimensions(
  file: Blob,
): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void; cleanup: () => void }> {
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(file);
    return {
      width: bmp.width,
      height: bmp.height,
      draw: (ctx, w, h) => ctx.drawImage(bmp, 0, 0, w, h),
      cleanup: () => bmp.close(),
    };
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed decoding image'));
      el.src = url;
    });
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      cleanup: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Canvas encoding returned null'));
      },
      type,
      quality,
    );
  });
}

/**
 * Compresses & re-encodes a pasted/picked image via offscreen `<canvas>` to <= 1600px JPEG,
 * automatically stripping EXIF GPS/device metadata and keeping size <= 1.2 MiB.
 */
export async function compressFeedbackImage(
  file: Blob,
  name = 'screenshot.jpg',
): Promise<AttachedFeedbackImage> {
  const decoded = await decodeToDimensions(file);
  try {
    const scale = Math.min(
      1,
      MAX_LONG_EDGE_PX / Math.max(1, decoded.width, decoded.height),
    );
    const targetW = Math.max(1, Math.round(decoded.width * scale));
    const targetH = Math.max(1, Math.round(decoded.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    decoded.draw(ctx, targetW, targetH);

    let quality = 0.82;
    let encoded = await canvasToBlob(canvas, 'image/jpeg', quality);
    while (encoded.size > MAX_COMPRESSED_BYTES && quality > 0.45) {
      quality = Math.max(0.45, quality - 0.14);
      encoded = await canvasToBlob(canvas, 'image/jpeg', quality);
    }

    if (encoded.size > MAX_COMPRESSED_BYTES) {
      throw new Error('حجم الصورة كبير جداً حتى بعد الضغط — اختر صورة أصغر.');
    }

    const id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    return {
      id,
      blob: encoded,
      previewUrl: URL.createObjectURL(encoded),
      sizeBytes: encoded.size,
      name: name.replace(/\.[^.]+$/, '') + '.jpg',
    };
  } finally {
    decoded.cleanup();
  }
}

export function extractClipboardImageFiles(
  clipboardData: DataTransfer | null | undefined,
): File[] {
  if (!clipboardData) return [];
  const files: File[] = [];
  if (clipboardData.items) {
    for (let i = 0; i < clipboardData.items.length; i += 1) {
      const item = clipboardData.items[i];
      if (item && item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
  }
  if (files.length === 0 && clipboardData.files) {
    for (let i = 0; i < clipboardData.files.length; i += 1) {
      const f = clipboardData.files[i];
      if (f && f.type.startsWith('image/')) files.push(f);
    }
  }
  return files;
}
