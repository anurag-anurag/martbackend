import { createHash, randomUUID } from 'node:crypto';
import { ProductPhoto } from '../models/product-photo.js';
import { audit, transaction } from '../db.js';
import { requireThat } from '../domain.js';
import { adjustmentSignature, normalizeAdjustment, processProductPhotograph } from './image-processor.js';
import { imageExtension } from './uploads.js';

const displayPattern = /^\/uploads\/([a-f0-9-]{36})-display\.webp$/;
const legacyPattern = /^\/uploads\/([a-f0-9-]{36}\.(?:jpg|png|webp))$/;

function variantMap(token) {
  return {
    320: `/uploads/${token}-320.webp`,
    480: `/uploads/${token}-small.webp`,
    800: `/uploads/${token}-800.webp`,
    1000: `/uploads/${token}-display.webp`,
  };
}

function responsePayload(row, processed = null) {
  const match = row.path.match(displayPattern);
  const variants = match ? variantMap(match[1]) : undefined;
  return {
    path: row.path,
    thumbnail: row.thumb,
    ...(variants ? { variants } : {}),
    width: row.width,
    height: row.height,
    occupancy: processed?.occupancy ?? row.occupancy ?? 88,
    ...(processed ? {
      sourceWidth: processed.sourceWidth,
      sourceHeight: processed.sourceHeight,
      trimmed: processed.trimmed,
      quality: processed.quality,
      adjust: processed.adjust,
      optimizedBytes: Object.values(processed.variants).reduce((sum, item) => sum + item.buffer.length, 0),
    } : {}),
  };
}

async function readStreamBuffer(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export async function processAndStorePhotograph({
  sourceBuffer,
  extension,
  originalName,
  media,
  actor,
  adjust,
  preserveOriginal = true,
  existingOriginalFilename = null,
}) {
  const sourceHash = createHash('sha256').update(sourceBuffer).digest('hex');
  const normalizedAdjust = normalizeAdjustment(adjust);
  const adjustKey = adjustmentSignature(normalizedAdjust);

  const duplicate = await ProductPhoto.findOne({ sourceHash, adjustKey }).lean();
  if (duplicate) {
    const fileKey = duplicate.path.replace('/uploads/', '');
    const stillExists = await media.find(fileKey).catch(() => null);
    if (stillExists) {
      return { ...responsePayload(duplicate), deduplicated: true };
    }
  }

  let processed;
  try {
    processed = await processProductPhotograph(sourceBuffer, normalizedAdjust);
  } catch {
    if (extension === 'heic') {
      requireThat(false, 415, "HEIC/HEIF photos are not supported directly on this server. Save or export as JPEG, PNG or WebP (or enable 'Most Compatible' camera format).");
    }
    requireThat(false, 415, 'Choose a readable static image under 64 megapixels.');
  }

  const token = randomUUID();
  const original = existingOriginalFilename || `${token}.${extension}`;
  const pathName = `${token}-display.webp`;
  const thumbName = `${token}-small.webp`;

  const assets = [
    ...(preserveOriginal && !existingOriginalFilename ? [[`.original-photos/${original}`, sourceBuffer]] : []),
    ...Object.values(processed.variants).map(item => [`${token}${item.suffix}`, item.buffer]),
  ];

  const stored = [];
  try {
    for (const [key, buffer] of assets) {
      await media.write(key, buffer);
      stored.push(key);
    }
    const result = await transaction(async session => {
      const [photo] = await ProductPhoto.create([{
        path: '/uploads/' + pathName,
        thumb: '/uploads/' + thumbName,
        original,
        width: processed.sourceWidth,
        height: processed.sourceHeight,
        sourceHash,
        adjustKey,
        occupancy: processed.occupancy,
        actor,
      }], { session });
      await audit(actor, 'upload', 'image', pathName, {
        size: sourceBuffer.length,
        name: originalName,
        width: processed.sourceWidth,
        height: processed.sourceHeight,
        adjustKey,
      }, session);
      return photo;
    });
    return responsePayload(result, processed);
  } catch (error) {
    if (!error.hasErrorLabel?.('UnknownTransactionCommitResult')) {
      await Promise.allSettled(stored.map(key => media.remove(key)));
    }
    throw error;
  }
}

export async function savePhotograph({ file, media, actor, adjust }) {
  const extension = imageExtension(file?.buffer);
  requireThat(extension, 415, 'Choose a JPEG, PNG, WebP or compatible HEIC photograph.');
  return processAndStorePhotograph({
    sourceBuffer: file.buffer,
    extension,
    originalName: file.originalname,
    media,
    actor,
    adjust,
    preserveOriginal: true,
  });
}

export async function reprocessPhotograph({ pathName, adjust, media, actor }) {
  const sourceKey = await originalPhotoKey(pathName);
  requireThat(sourceKey, 404, 'Original photograph not found.');
  const file = await media.find(sourceKey);
  requireThat(file, 404, 'Original photograph file is missing.');
  const sourceBuffer = await readStreamBuffer(media.stream(file));
  const extension = imageExtension(sourceBuffer) || 'jpg';
  const existingOriginalFilename = sourceKey.startsWith('.original-photos/') ? sourceKey.slice('.original-photos/'.length) : sourceKey;
  return processAndStorePhotograph({
    sourceBuffer,
    extension,
    originalName: existingOriginalFilename,
    media,
    actor,
    adjust,
    preserveOriginal: false,
    existingOriginalFilename,
  });
}

export function uploadedPhoto(pathName) {
  return displayPattern.test(pathName) || legacyPattern.test(pathName);
}

export async function originalPhotoKey(pathName) {
  const display = pathName.match(displayPattern);
  const legacy = pathName.match(legacyPattern);
  if (!display && !legacy) return null;
  const row = display ? await ProductPhoto.findOne({ path: pathName }).select('original').lean() : null;
  if (legacy) return legacy[1];
  return row && /^[a-f0-9-]{36}\.(?:jpg|png|webp|heic)$/.test(row.original) ? `.original-photos/${row.original}` : null;
}
