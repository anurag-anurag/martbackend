import { createHash } from 'node:crypto';
import path from 'node:path';
import mongoose from 'mongoose';
import { getConfig } from '../src/config.js';
import { connect } from '../src/db.js';
import { Product } from '../src/models.js';
import { ProductPhoto } from '../src/models/product-photo.js';
import { IMAGE_VARIANTS, processProductPhotograph } from '../src/services/image-processor.js';
import { createMediaStore } from '../src/services/media-storage.js';
import { originalPhotoKey } from '../src/services/photo-processing.js';

const args = new Set(process.argv.slice(2));
const apply = args.has('--apply');
const force = args.has('--force');
const dryRun = !apply || args.has('--dry-run');
const numArg = (name, fallback) => {
  const entry = process.argv.find(arg => arg.startsWith(`--${name}=`));
  const parsed = entry ? Number(entry.split('=')[1]) : fallback;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};
const batchSize = numArg('batch-size', 8);
const limit = numArg('limit', 0);
const maxRetries = numArg('retries', 2);

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function replaceMediaKey(media, key, buffer) {
  await media.remove(key).catch(() => {});
  await media.write(key, buffer);
}

async function withRetry(task, retries) {
  let attempt = 0;
  for (;;) {
    try {
      return await task();
    } catch (error) {
      attempt += 1;
      if (attempt > retries) throw error;
      await new Promise(resolve => setTimeout(resolve, 250 * attempt));
    }
  }
}

const config = getConfig();
const uploadDir = path.resolve(process.cwd(), config.UPLOAD_DIR);
const media = createMediaStore(uploadDir, config.MEDIA_STORAGE);

await connect(config);
try {
  const photos = await ProductPhoto.find().select('path thumb original sourceHash adjustKey').lean();
  const seenPaths = new Set(photos.map(row => row.path));
  const extraLegacy = [];

  for await (const product of Product.find().select('images variants.images').lean().cursor()) {
    const candidates = [
      ...(product.images || []),
      ...(product.variants || []).flatMap(variant => variant.images || []),
    ];
    for (const entry of candidates) {
      if (typeof entry === 'string' && /^\/uploads\/[a-f0-9-]{36}-display\.webp$/.test(entry) && !seenPaths.has(entry)) {
        seenPaths.add(entry);
        extraLegacy.push({ path: entry, adjustKey: '' });
      }
    }
  }

  const queue = [...photos, ...extraLegacy].slice(0, limit || undefined);
  const seenHashes = new Set();
  const report = {
    dryRun,
    storageMode: config.MEDIA_STORAGE,
    batchSize,
    totalFound: queue.length,
    processed: 0,
    skipped: 0,
    duplicates: 0,
    failed: [],
    sourceBytes: 0,
    optimizedBytes: 0,
  };

  for (let start = 0; start < queue.length; start += batchSize) {
    const slice = queue.slice(start, start + batchSize);
    for (const row of slice) {
      try {
        const displayMatch = row.path.match(/^\/uploads\/([a-f0-9-]{36})-display\.webp$/);
        if (!displayMatch) {
          report.skipped += 1;
          continue;
        }
        const token = displayMatch[1];
        const has320 = await media.find(`${token}-320.webp`);
        const has800 = await media.find(`${token}-800.webp`);
        if (has320 && has800 && !force) {
          report.skipped += 1;
          continue;
        }

        const sourceKey = (await originalPhotoKey(row.path)) || `${token}-display.webp`;
        const sourceFile = await media.find(sourceKey);
        if (!sourceFile) {
          report.failed.push({ path: row.path, reason: 'Source file not found in storage' });
          continue;
        }

        const sourceBuffer = await streamToBuffer(media.stream(sourceFile));
        const sourceHash = createHash('sha256').update(sourceBuffer).digest('hex');
        if (seenHashes.has(sourceHash)) report.duplicates += 1;
        else seenHashes.add(sourceHash);

        report.sourceBytes += sourceBuffer.length;
        const result = await withRetry(() => processProductPhotograph(sourceBuffer, { mode: 'auto' }), maxRetries);
        const variantTotal = Object.values(result.variants).reduce((sum, item) => sum + item.buffer.length, 0);
        report.optimizedBytes += variantTotal;

        if (!dryRun) {
          for (const variant of IMAGE_VARIANTS) {
            await replaceMediaKey(media, `${token}${variant.suffix}`, result.variants[variant.key].buffer);
          }
          await ProductPhoto.updateOne(
            { path: row.path },
            { $set: { sourceHash, adjustKey: result.adjustKey, occupancy: result.occupancy, width: result.sourceWidth, height: result.sourceHeight } },
          );
        }
        report.processed += 1;
      } catch (error) {
        report.failed.push({ path: row.path, reason: error.message });
      }
    }
    console.log(`Batch progress: ${Math.min(start + slice.length, queue.length)}/${queue.length}`);
  }

  console.log(JSON.stringify(report, null, 2));
} finally {
  await mongoose.disconnect();
}
