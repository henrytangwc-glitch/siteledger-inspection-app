/**
 * Client-side image optimization and vector-annotation rendering utilities.
 */

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image.'));
    img.src = src;
  });
}

/**
 * Reads an image File (or Blob) and returns an optimized JPEG Data URL capped at maxDim px.
 */
export async function compressImageFile(file, maxDim = 1200, quality = 0.8) {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImage(objectUrl);
    let { naturalWidth: w, naturalHeight: h } = img;
    if (w > maxDim || h > maxDim) {
      const ratio = Math.min(maxDim / w, maxDim / h);
      w = Math.max(1, Math.round(w * ratio));
      h = Math.max(1, Math.round(h * ratio));
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);

    return {
      dataUrl: canvas.toDataURL('image/jpeg', quality),
      width: w,
      height: h,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Downscales an existing image Data URL to a compact JPEG for portable mobile Save Codes.
 */
export async function resizeDataUrl(dataUrl, maxDim = 480, quality = 0.58) {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    return dataUrl || '';
  }
  const img = await loadImage(dataUrl);
  let { naturalWidth: w, naturalHeight: h } = img;
  if (w > maxDim || h > maxDim) {
    const ratio = Math.min(maxDim / w, maxDim / h);
    w = Math.max(1, Math.round(w * ratio));
    h = Math.max(1, Math.round(h * ratio));
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', quality);
}

/**
 * Draws a single normalized annotation shape onto a Canvas 2D context.
 * All shape coordinates are stored normalized (0..1) relative to image width/height so
 * annotations scale cleanly at any canvas resolution.
 */
export function drawAnnotationShape(ctx, shape, width, height) {
  const scale = Math.max(width, height) / 900;
  const lineWidth = Math.max(2, (shape.strokeWidth || 4) * scale);

  ctx.save();
  ctx.strokeStyle = shape.color || '#dc2626';
  ctx.fillStyle = shape.color || '#dc2626';
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Subtle dark halo for legibility over bright ceilings or dark mechanical rooms
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
  ctx.shadowBlur = 4 * scale;

  if (shape.type === 'arrow') {
    const x1 = shape.x1 * width;
    const y1 = shape.y1 * height;
    const x2 = shape.x2 * width;
    const y2 = shape.y2 * height;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = Math.max(14, lineWidth * 4.2);

    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
  } else if (shape.type === 'circle') {
    const x1 = shape.x1 * width;
    const y1 = shape.y1 * height;
    const x2 = shape.x2 * width;
    const y2 = shape.y2 * height;
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const rx = Math.abs(x2 - x1) / 2;
    const ry = Math.abs(y2 - y1) / 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(2, rx), Math.max(2, ry), 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (shape.type === 'rect') {
    const x = Math.min(shape.x1, shape.x2) * width;
    const y = Math.min(shape.y1, shape.y2) * height;
    const w = Math.abs(shape.x2 - shape.x1) * width;
    const h = Math.abs(shape.y2 - shape.y1) * height;
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.stroke();
  } else if (shape.type === 'pen' && Array.isArray(shape.points) && shape.points.length > 1) {
    ctx.beginPath();
    ctx.moveTo(shape.points[0].x * width, shape.points[0].y * height);
    for (let i = 1; i < shape.points.length; i++) {
      ctx.lineTo(shape.points[i].x * width, shape.points[i].y * height);
    }
    ctx.stroke();
  } else if (shape.type === 'text' && shape.text) {
    const x = shape.x1 * width;
    const y = shape.y1 * height;
    const fontSize = Math.max(15, Math.round(20 * scale));
    ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    const metrics = ctx.measureText(shape.text);
    const padX = Math.round(10 * scale);
    const padY = Math.round(6 * scale);
    const boxW = metrics.width + padX * 2;
    const boxH = fontSize + padY * 2;

    ctx.shadowBlur = 6 * scale;
    ctx.fillStyle = shape.color || '#dc2626';
    ctx.beginPath();
    ctx.roundRect(x, y - boxH + padY, boxW, boxH, 6 * scale);
    ctx.fill();

    ctx.shadowBlur = 0;
    ctx.fillStyle = shape.color === '#ffffff' || shape.color === '#f59e0b' ? '#111827' : '#ffffff';
    ctx.fillText(shape.text, x + padX, y);
  }

  ctx.restore();
}

/**
 * Renders original photo + vector annotations into a flattened JPEG Data URL.
 */
export async function flattenAnnotationsToDataUrl(originalDataUrl, annotations = [], quality = 0.88) {
  if (!annotations || annotations.length === 0) {
    return originalDataUrl;
  }
  const img = await loadImage(originalDataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  for (const shape of annotations) {
    drawAnnotationShape(ctx, shape, canvas.width, canvas.height);
  }
  return canvas.toDataURL('image/jpeg', quality);
}

/**
 * Fetches an image URL (e.g. bundled sample photo) and converts it into a JPEG Data URL.
 */
export async function fetchUrlAsJpegDataUrl(url, maxDim = 1400) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch image: ${url}`);
  const blob = await res.blob();
  return compressImageFile(blob, maxDim, 0.86);
}
