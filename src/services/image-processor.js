import sharp from 'sharp';

export const MAX_INPUT_PIXELS = 64_000_000;
export const MASTER_CANVAS_SIZE = 1000;
export const SAFE_FILL_RATIO = 0.94;

export const IMAGE_VARIANTS = [
  { key: '320', suffix: '-320.webp', size: 320, quality: 81 },
  { key: '480', suffix: '-small.webp', size: 480, quality: 83 },
  { key: '800', suffix: '-800.webp', size: 800, quality: 85 },
  { key: '1000', suffix: '-display.webp', size: 1000, quality: 88 },
];

const WHITE = { r: 255, g: 255, b: 255, alpha: 1 };
const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function normalizeAdjustment(raw) {
  let parsed = raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = {};
    }
  }
  if (!parsed || typeof parsed !== 'object') parsed = {};
  const mode = ['auto', 'manual', 'original'].includes(parsed.mode) ? parsed.mode : 'auto';
  const rawRotate = Number(parsed.rotate) || 0;
  const rotate = [0, 90, 180, 270].includes(((rawRotate % 360) + 360) % 360)
    ? ((rawRotate % 360) + 360) % 360
    : 0;
  const zoom = mode === 'manual' ? clamp(Number(parsed.zoom) || 1, 0.65, 2.4) : 1;
  const offsetX = mode === 'manual' ? clamp(Number(parsed.offsetX) || 0, -0.45, 0.45) : 0;
  const offsetY = mode === 'manual' ? clamp(Number(parsed.offsetY) || 0, -0.45, 0.45) : 0;
  return { mode, rotate, zoom: Math.round(zoom * 100) / 100, offsetX: Math.round(offsetX * 1000) / 1000, offsetY: Math.round(offsetY * 1000) / 1000 };
}

export function adjustmentSignature(adjust) {
  if (adjust.mode === 'auto' && adjust.rotate === 0) return 'auto';
  return `${adjust.mode}:${adjust.rotate}:${adjust.zoom}:${adjust.offsetX}:${adjust.offsetY}`;
}

async function analyzeBorder(orientedPipeline, width, height) {
  const probeSize = Math.max(24, Math.min(180, Math.max(width, height)));
  const { data, info } = await orientedPipeline
    .clone()
    .resize(probeSize, probeSize, { fit: 'inside', withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pw = info.width;
  const ph = info.height;
  const channels = info.channels;
  const samples = [];
  const band = Math.max(1, Math.min(4, Math.floor(Math.min(pw, ph) * 0.04)));

  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      if (x < band || x >= pw - band || y < band || y >= ph - band) {
        const offset = (y * pw + x) * channels;
        samples.push([data[offset], data[offset + 1], data[offset + 2], data[offset + 3]]);
      }
    }
  }

  if (!samples.length) {
    return { transparent: false, uniform: false, nearWhite: false, cornerStd: 99, luminance: 128 };
  }

  const count = samples.length;
  let sumR = 0, sumG = 0, sumB = 0, sumA = 0;
  for (const [r, g, b, a] of samples) {
    sumR += r;
    sumG += g;
    sumB += b;
    sumA += a;
  }
  const meanR = sumR / count;
  const meanG = sumG / count;
  const meanB = sumB / count;
  const meanA = sumA / count;

  let varSum = 0;
  for (const [r, g, b] of samples) {
    const dr = r - meanR;
    const dg = g - meanG;
    const db = b - meanB;
    varSum += (dr * dr + dg * dg + db * db) / 3;
  }
  const cornerStd = Math.sqrt(varSum / count);
  const luminance = 0.2126 * meanR + 0.7152 * meanG + 0.0722 * meanB;

  return {
    transparent: meanA < 48,
    uniform: meanA < 48 || cornerStd < 20,
    nearWhite: meanA >= 220 && luminance >= 228 && cornerStd < 22,
    cornerStd,
    luminance,
  };
}

async function computeSharpness(orientedPipeline, width, height) {
  if (Math.min(width, height) < 64) return 24;
  const { data, info } = await orientedPipeline
    .clone()
    .resize(160, 160, { fit: 'inside', withoutEnlargement: true })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pw = info.width;
  const ph = info.height;
  if (pw < 8 || ph < 8) return 24;

  let lapSum = 0;
  let pixels = 0;
  for (let y = 1; y < ph - 1; y++) {
    for (let x = 1; x < pw - 1; x++) {
      const i = y * pw + x;
      const lap = Math.abs(4 * data[i] - data[i - 1] - data[i + 1] - data[i - pw] - data[i + pw]);
      lapSum += lap;
      pixels++;
    }
  }
  return pixels ? Math.round((lapSum / pixels) * 100) / 100 : 24;
}

async function smartSaliencyCrop(orientedPipeline, width, height) {
  const ratio = Math.max(width, height) / Math.max(1, Math.min(width, height));
  if (ratio <= 1.15 || Math.min(width, height) < 64) {
    return null;
  }
  const { data, info } = await orientedPipeline
    .clone()
    .resize(160, 160, { fit: 'inside', withoutEnlargement: true })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pw = info.width;
  const ph = info.height;
  if (pw < 12 || ph < 12) return null;

  const rowEnergy = new Float64Array(ph);
  const colEnergy = new Float64Array(pw);
  let totalEnergy = 0;

  for (let y = 1; y < ph - 1; y++) {
    for (let x = 1; x < pw - 1; x++) {
      const i = y * pw + x;
      const gx = Math.abs(data[i + 1] - data[i - 1]);
      const gy = Math.abs(data[i + pw] - data[i - pw]);
      const g = gx + gy;
      rowEnergy[y] += g;
      colEnergy[x] += g;
      totalEnergy += g;
    }
  }

  if (totalEnergy <= 0) return null;

  const targetSide = Math.min(pw, ph);
  let bestStart = 0;
  let bestEnergy = -1;

  if (ph > pw) {
    for (let top = 0; top <= ph - targetSide; top++) {
      let sum = 0;
      for (let y = top; y < top + targetSide; y++) sum += rowEnergy[y];
      if (sum > bestEnergy) {
        bestEnergy = sum;
        bestStart = top;
      }
    }
    const lostRatio = 1 - bestEnergy / totalEnergy;
    if (lostRatio <= 0.12) {
      const scaleY = height / ph;
      const cropTop = clamp(Math.round(bestStart * scaleY), 0, Math.max(0, height - width));
      const cropHeight = Math.min(width, height - cropTop);
      const cropped = await orientedPipeline
        .clone()
        .extract({ left: 0, top: cropTop, width, height: cropHeight })
        .png({ compressionLevel: 1 })
        .toBuffer({ resolveWithObject: true });
      return { buffer: cropped.data, width: cropped.info.width, height: cropped.info.height, trimmed: true };
    }
  } else {
    for (let left = 0; left <= pw - targetSide; left++) {
      let sum = 0;
      for (let x = left; x < left + targetSide; x++) sum += colEnergy[x];
      if (sum > bestEnergy) {
        bestEnergy = sum;
        bestStart = left;
      }
    }
    const lostRatio = 1 - bestEnergy / totalEnergy;
    if (lostRatio <= 0.12) {
      const scaleX = width / pw;
      const cropLeft = clamp(Math.round(bestStart * scaleX), 0, Math.max(0, width - height));
      const cropWidth = Math.min(height, width - cropLeft);
      const cropped = await orientedPipeline
        .clone()
        .extract({ left: cropLeft, top: 0, width: cropWidth, height })
        .png({ compressionLevel: 1 })
        .toBuffer({ resolveWithObject: true });
      return { buffer: cropped.data, width: cropped.info.width, height: cropped.info.height, trimmed: true };
    }
  }

  return null;
}

async function safeTrim(orientedPipeline, width, height, border) {
  if (Math.min(width, height) < 32) {
    const raw = await orientedPipeline.clone().png().toBuffer({ resolveWithObject: true });
    return { buffer: raw.data, width: raw.info.width, height: raw.info.height, trimmed: false };
  }

  let threshold = 0;
  if (border.transparent) threshold = 10;
  else if (border.uniform) threshold = clamp(Math.round(border.cornerStd * 1.3 + 10), 12, 26);
  else if (border.luminance >= 242 && border.cornerStd < 28) threshold = 8;

  if (threshold > 0) {
    try {
      const trimmed = await orientedPipeline
        .clone()
        .trim({ threshold })
        .png()
        .toBuffer({ resolveWithObject: true });
      const areaRatio = (trimmed.info.width * trimmed.info.height) / (width * height);
      const meaningful = trimmed.info.width < width * 0.97 || trimmed.info.height < height * 0.97;
      if (trimmed.info.width >= 24 && trimmed.info.height >= 24 && areaRatio >= 0.14 && meaningful) {
        return { buffer: trimmed.data, width: trimmed.info.width, height: trimmed.info.height, trimmed: true, cleanEdge: true };
      }
    } catch {
      /* Uniform single-color images fail trim cleanly and keep original bounds. */
    }
  }

  if (!border.uniform) {
    const smart = await smartSaliencyCrop(orientedPipeline, width, height);
    if (smart) return smart;
  }

  const full = await orientedPipeline.clone().png().toBuffer({ resolveWithObject: true });
  return { buffer: full.data, width: full.info.width, height: full.info.height, trimmed: false };
}

async function renderCanvasVariant({ buffer, width, height, canvasSize, background, adjust, ambientBackdrop = false }) {
  const aspectDelta = Math.abs(width - height) / Math.max(width, height);
  const fullScene = ambientBackdrop && adjust.mode === 'auto';
  const fillRatio = adjust.mode === 'original' ? 0.96 : fullScene ? 1 : SAFE_FILL_RATIO;
  const targetBox = Math.round(canvasSize * fillRatio);
  const baseScale = Math.min(targetBox / width, targetBox / height);
  const maxUpscale = Math.max(width, height) < targetBox ? 1.4 : baseScale;
  const safeBaseScale = adjust.mode === 'manual' ? baseScale : Math.min(baseScale, maxUpscale);
  const zoom = adjust.mode === 'manual' ? adjust.zoom : 1;

  const targetW = Math.max(1, Math.round(width * safeBaseScale * zoom));
  const targetH = Math.max(1, Math.round(height * safeBaseScale * zoom));

  let scaled = sharp(buffer).resize(targetW, targetH, {
    fit: 'fill',
    kernel: sharp.kernel.lanczos3,
  });

  const shiftX = adjust.mode === 'manual' ? Math.round(adjust.offsetX * canvasSize) : 0;
  const shiftY = adjust.mode === 'manual' ? Math.round(adjust.offsetY * canvasSize) : 0;

  let drawLeft = Math.round((canvasSize - targetW) / 2) + shiftX;
  let drawTop = Math.round((canvasSize - targetH) / 2) + shiftY;

  let extractLeft = 0;
  let extractTop = 0;
  let extractWidth = targetW;
  let extractHeight = targetH;

  if (drawLeft < 0) {
    extractLeft = clamp(-drawLeft, 0, Math.max(0, targetW - 1));
    extractWidth = Math.max(1, Math.min(targetW - extractLeft, canvasSize));
    drawLeft = 0;
  } else if (drawLeft + extractWidth > canvasSize) {
    extractWidth = Math.max(1, canvasSize - drawLeft);
  }

  if (drawTop < 0) {
    extractTop = clamp(-drawTop, 0, Math.max(0, targetH - 1));
    extractHeight = Math.max(1, Math.min(targetH - extractTop, canvasSize));
    drawTop = 0;
  } else if (drawTop + extractHeight > canvasSize) {
    extractHeight = Math.max(1, canvasSize - drawTop);
  }

  if (extractLeft > 0 || extractTop > 0 || extractWidth < targetW || extractHeight < targetH) {
    scaled = scaled.extract({ left: extractLeft, top: extractTop, width: extractWidth, height: extractHeight });
  }

  const fg = await scaled.toBuffer();

  const canvasBase = fullScene && aspectDelta > 0.06
    ? sharp(buffer)
        .resize(canvasSize, canvasSize, { fit: 'cover', position: 'centre' })
        .blur(26)
        .modulate({ brightness: 0.92 })
        .ensureAlpha()
    : sharp({
        create: { width: canvasSize, height: canvasSize, channels: 4, background },
      });

  return canvasBase
    .composite([{ input: fg, left: drawLeft, top: drawTop }])
    .webp({ quality: IMAGE_VARIANTS.find(v => v.size === canvasSize)?.quality || 84, effort: 5, alphaQuality: 95, smartSubsample: true })
    .toBuffer();
}

export async function processProductPhotograph(inputBuffer, rawAdjust) {
  const adjust = normalizeAdjustment(rawAdjust);
  const source = sharp(inputBuffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'truncated' });
  const meta = await source.metadata();
  if (!meta.width || !meta.height || (meta.pages && meta.pages > 1)) {
    throw new Error('Invalid static image.');
  }

  let oriented = source.clone().autoOrient();
  if (adjust.rotate) oriented = oriented.rotate(adjust.rotate);

  // Measure post-orientation bounds and cap working canvas at 2200px to keep memory bounded on Render.
  const orientedProbe = await oriented.clone().png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });
  const srcWidth = orientedProbe.info.width;
  const srcHeight = orientedProbe.info.height;
  const workingBuffer = Math.max(srcWidth, srcHeight) > 2200
    ? await sharp(orientedProbe.data).resize(2200, 2200, { fit: 'inside', withoutEnlargement: true }).png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true })
    : orientedProbe;
  const orientedPipeline = sharp(workingBuffer.data);

  const [border, blurScore] = await Promise.all([
    analyzeBorder(orientedPipeline, workingBuffer.info.width, workingBuffer.info.height),
    computeSharpness(orientedPipeline, srcWidth, srcHeight),
  ]);

  const prepared = adjust.mode === 'auto'
    ? await safeTrim(orientedPipeline, workingBuffer.info.width, workingBuffer.info.height, border)
    : { buffer: workingBuffer.data, width: workingBuffer.info.width, height: workingBuffer.info.height, trimmed: false };

  const postBorder = prepared.trimmed
    ? await analyzeBorder(sharp(prepared.buffer), prepared.width, prepared.height)
    : border;

  let finalPrepared = prepared;
  if (prepared.cleanEdge && !postBorder.transparent && !postBorder.nearWhite && prepared.width > 64 && prepared.height > 64) {
    const clean = await sharp(prepared.buffer)
      .extract({ left: 2, top: 2, width: prepared.width - 4, height: prepared.height - 4 })
      .png({ compressionLevel: 1 })
      .toBuffer({ resolveWithObject: true });
    finalPrepared = { buffer: clean.data, width: clean.info.width, height: clean.info.height, trimmed: true };
  }

  const background = postBorder.transparent ? TRANSPARENT : WHITE;
  const ambientBackdrop = !postBorder.transparent && !postBorder.nearWhite;
  const rendered = await Promise.all(
    IMAGE_VARIANTS.map(async variant => ({
      ...variant,
      buffer: await renderCanvasVariant({
        buffer: finalPrepared.buffer,
        width: finalPrepared.width,
        height: finalPrepared.height,
        canvasSize: variant.size,
        background,
        adjust,
        ambientBackdrop,
      }),
    })),
  );

  const masterScale = Math.min((MASTER_CANVAS_SIZE * (adjust.mode === 'original' ? 0.96 : SAFE_FILL_RATIO)) / finalPrepared.width, (MASTER_CANVAS_SIZE * (adjust.mode === 'original' ? 0.96 : SAFE_FILL_RATIO)) / finalPrepared.height);
  const clampedScale = adjust.mode === 'manual' ? masterScale * adjust.zoom : Math.min(masterScale, Math.max(finalPrepared.width, finalPrepared.height) < MASTER_CANVAS_SIZE * SAFE_FILL_RATIO ? 1.4 : masterScale);
  const occupiedArea = clamp(Math.round(((finalPrepared.width * clampedScale) * (finalPrepared.height * clampedScale)) / (MASTER_CANVAS_SIZE * MASTER_CANVAS_SIZE) * 100), 1, 100);
  const longestFill = clamp(Math.round((Math.max(finalPrepared.width, finalPrepared.height) * clampedScale / MASTER_CANVAS_SIZE) * 100), 1, 100);

  const warnings = [];
  const lowResolution = Math.max(srcWidth, srcHeight) < 420 && Math.max(srcWidth, srcHeight) >= 48;
  const blurry = blurScore < 3.2 && Math.min(srcWidth, srcHeight) >= 240;
  if (lowResolution) warnings.push('Low-resolution photo: upload a clearer photo for sharper zoom.');
  if (blurry) warnings.push('Photo looks blurry: try retaking in sharper focus or better lighting.');

  return {
    adjust,
    adjustKey: adjustmentSignature(adjust),
    sourceWidth: srcWidth,
    sourceHeight: srcHeight,
    preparedWidth: finalPrepared.width,
    preparedHeight: finalPrepared.height,
    trimmed: prepared.trimmed,
    occupancy: longestFill,
    areaCoverage: occupiedArea,
    transparent: border.transparent,
    quality: {
      status: warnings.length ? 'warn' : 'good',
      lowResolution,
      blurry,
      blurScore,
      warnings,
    },
    variants: Object.fromEntries(rendered.map(item => [item.key, item])),
  };
}
