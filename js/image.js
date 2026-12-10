import { getContrastTextColor } from './color.js';

let _supportsWebP = null;
export function supportsWebP() {
  if (_supportsWebP !== null) return _supportsWebP;
  try {
    const c = document.createElement('canvas');
    c.width = 2; c.height = 2;
    _supportsWebP = c.toDataURL('image/webp').startsWith('data:image/webp');
  } catch (e) {
    _supportsWebP = false;
  }
  return _supportsWebP;
}

/** 優先輸出 WebP 以節省 30-50% 儲存空間，不支援時自動退回 JPEG */
export function encodeCanvasToOptimalDataUrl(canvasEl, quality = 0.78) {
  if (supportsWebP()) {
    const webp = canvasEl.toDataURL('image/webp', quality);
    if (webp.startsWith('data:image/webp')) return webp;
  }
  return canvasEl.toDataURL('image/jpeg', quality);
}

/** 將圖片或影片繪製至 1:1 正方形畫布（支援縮放、平移與雜誌白框模式） */
export function renderCroppedSquare(canvasEl, sourceEl, srcW, srcH, opts = {}) {
  const size = opts.size || 380;
  const zoom = Math.max(1, Number(opts.zoom || 1));
  const offsetX = Number(opts.offsetX || 0); // -0.5 to 0.5
  const offsetY = Number(opts.offsetY || 0);
  const editorialFrame = Boolean(opts.editorialFrame);

  canvasEl.width = size;
  canvasEl.height = size;
  const ctx = canvasEl.getContext('2d', { willReadFrequently: true });

  ctx.fillStyle = '#FAF8F5';
  ctx.fillRect(0, 0, size, size);

  const pad = editorialFrame ? Math.round(size * 0.08) : 0;
  const inner = size - pad * 2;

  ctx.save();
  if (editorialFrame) {
    ctx.beginPath();
    ctx.rect(pad, pad, inner, inner);
    ctx.clip();
  }

  const baseScale = Math.max(inner / srcW, inner / srcH);
  const scale = baseScale * zoom;
  const dw = srcW * scale;
  const dh = srcH * scale;
  const maxShiftX = Math.max(0, (dw - inner) / 2);
  const maxShiftY = Math.max(0, (dh - inner) / 2);
  const dx = pad + (inner - dw) / 2 + (offsetX * 2 * maxShiftX);
  const dy = pad + (inner - dh) / 2 + (offsetY * 2 * maxShiftY);

  ctx.drawImage(sourceEl, dx, dy, dw, dh);
  ctx.restore();

  if (editorialFrame) {
    ctx.strokeStyle = 'rgba(30, 30, 30, 0.08)';
    ctx.lineWidth = 2;
    ctx.strokeRect(pad, pad, inner, inner);
  }

  return encodeCanvasToOptimalDataUrl(canvasEl, 0.78);
}

export function extractDominantColorFromCanvas(canvasEl) {
  const ctx = canvasEl.getContext('2d', { willReadFrequently: true });
  const w = canvasEl.width;
  const h = canvasEl.height;
  const imgData = ctx.getImageData(0, 0, w, h).data;

  const corners = [[2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3]];
  let bgR = 0, bgG = 0, bgB = 0;
  for (const [cx, cy] of corners) {
    const idx = (Math.max(0, cy) * w + Math.max(0, cx)) * 4;
    bgR += imgData[idx]; bgG += imgData[idx + 1]; bgB += imgData[idx + 2];
  }
  bgR /= 4; bgG /= 4; bgB /= 4;

  const buckets = new Map();
  const startX = Math.floor(w * 0.2), endX = Math.floor(w * 0.8);
  const startY = Math.floor(h * 0.2), endY = Math.floor(h * 0.8);
  const step = Math.max(1, Math.floor((w * h) / 12000));

  for (let y = startY; y < endY; y += step) {
    for (let x = startX; x < endX; x += step) {
      const idx = (y * w + x) * 4;
      if (imgData[idx + 3] < 128) continue;
      const r = imgData[idx], g = imgData[idx + 1], b = imgData[idx + 2];
      if (Math.hypot(r - bgR, g - bgG, b - bgB) < 28) continue;
      const key = `${r >> 4},${g >> 4},${b >> 4}`;
      const prev = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0 };
      prev.count++; prev.r += r; prev.g += g; prev.b += b;
      buckets.set(key, prev);
    }
  }

  if (buckets.size === 0) {
    const midIdx = (Math.floor(h / 2) * w + Math.floor(w / 2)) * 4;
    return { r: imgData[midIdx], g: imgData[midIdx + 1], b: imgData[midIdx + 2] };
  }

  let topBucket = null;
  for (const b of buckets.values()) {
    if (!topBucket || b.count > topBucket.count) topBucket = b;
  }
  return {
    r: Math.round(topBucket.r / topBucket.count),
    g: Math.round(topBucket.g / topBucket.count),
    b: Math.round(topBucket.b / topBucket.count)
  };
}

export function generateGarmentSvgDataUrl(category, hex) {
  const stroke = getContrastTextColor(hex) === '#FFFFFF' ? 'rgba(255,255,255,0.35)' : 'rgba(30,30,30,0.2)';
  const shapes = {
    '外套': `<path d="M55 30 L85 20 L115 20 L145 30 L170 65 L150 80 L138 62 L138 175 L62 175 L62 62 L50 80 L30 65 Z" fill="${hex}" stroke="${stroke}" stroke-width="3"/><line x1="100" y1="22" x2="100" y2="175" stroke="${stroke}" stroke-width="2.5"/>`,
    '上衣': `<path d="M60 35 L82 26 Q100 38 118 26 L140 35 L168 65 L146 84 L134 70 L134 168 L66 168 L66 70 L54 84 L32 65 Z" fill="${hex}" stroke="${stroke}" stroke-width="3"/>`,
    '下身': `<path d="M62 28 L138 28 L146 175 L110 175 L100 85 L90 175 L54 175 Z" fill="${hex}" stroke="${stroke}" stroke-width="3"/>`,
    '連身/套裝': `<path d="M72 28 L128 28 L136 85 L158 175 L42 175 L64 85 Z" fill="${hex}" stroke="${stroke}" stroke-width="3"/>`,
    '鞋履': `<path d="M40 120 Q45 90 70 92 L95 112 Q130 112 162 128 Q168 148 152 152 L42 152 Q34 148 40 120 Z" fill="${hex}" stroke="${stroke}" stroke-width="3"/>`,
    '配飾': `<rect x="55" y="75" width="90" height="82" rx="14" fill="${hex}" stroke="${stroke}" stroke-width="3"/><path d="M75 75 C75 40 125 40 125 75" fill="none" stroke="${hex}" stroke-width="7"/>`
  };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="#FAF8F5"/>${shapes[category] || shapes['上衣']}</svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
