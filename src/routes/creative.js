import { Router } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import multer from 'multer';
import sharp from 'sharp';
import { z } from 'zod';
import { MANAGEMENT, allow } from '../auth.js';
import { Category, Product } from '../models.js';
import { CreativeAsset, CreativeDesign, CreativeEvent } from '../models/creative.js';
import { audit, transaction } from '../db.js';
import { escapeRegex, requireThat } from '../domain.js';
import { limit, validateBody } from '../middlewares/http.js';
import { imageExtension } from '../services/uploads.js';

const assetId = /^[a-f0-9]{64}$/;
const objectId = /^[a-f0-9]{24}$/;
const sourceTypes = ['canva', 'upload', 'poster', 'enhancement'];
const image = z.string().regex(assetId);
const id = z.string().regex(objectId);
const placement = z.enum(['hero', 'category', 'sia']);
const hex = z.string().regex(/^#[a-f\d]{6}$/i);
const configSchema = z.object({
  headline: z.string().trim().max(100), message: z.string().trim().max(150),
  background: hex, foreground: hex, accent: hex, gradient: z.boolean(),
  imagePosition: z.enum(['left', 'right', 'top']), imageScale: z.number().min(.65).max(1.15),
  pricePosition: z.enum(['bottom', 'inline']), fontScale: z.number().min(.75).max(1.2),
  offerBadge: z.boolean(), decoration: z.boolean(), branding: z.boolean(), variant: z.string().max(100),
}).strict();
const draft = z.object({
  title: z.string().trim().min(1).max(100), template: z.string().trim().min(1).max(70),
  format: z.string().trim().min(1).max(50), config: configSchema,
  product: id.optional(), category: id.optional(), canvaUrl: z.url().max(350)
    .refine(value => /^https:\/\/(?:www\.)?canva\.com\/design\/[a-z\d_-]+(?:\/[a-z\d_-]+)*(?:\?[^#]*)?$/i.test(value))
    .optional(),
  image: image.optional(), mobileImage: image.optional(), photo: image.optional(),
}).strict();
const approval = z.object({
  placement, startsAt: z.iso.datetime(), endsAt: z.iso.datetime(),
}).strict().refine(value => Date.parse(value.endsAt) > Date.parse(value.startsAt), 'End must be after start.');
const event = z.object({ operation: z.enum(['poster-export', 'enhancement-export', 'export-failed']) }).strict();

const creativeRoot = '/api/v1/creative';
const adminRoot = '/api/v1/admin/creative';
const active = (now = new Date()) => ({ placement: { $in: placement.options }, startsAt: { $lte: now }, endsAt: { $gt: now } });
const href = (root, key, variant) => key ? root + '/assets/' + key + '/' + variant : '';
function imageUrls(root, asset) {
  return {
    url: href(root, asset._id, 'display'),
    thumbnail: href(root, asset._id, 'thumb'),
    fallback: href(root, asset._id, 'fallback'),
    width: asset.width, height: asset.height, thumbnailWidth: asset.thumbnailWidth,
  };
}
const listAsset = asset => {
  const { _id, name, source, createdAt, originalBytes, optimizedBytes } = asset;
  return { _id, name, source, createdAt, originalBytes, optimizedBytes, ...imageUrls(adminRoot, asset) };
};

async function uploadAsset(file, data, media, actor) {
  const extension = imageExtension(file?.buffer);
  requireThat(extension, 415, 'Choose a JPEG, PNG or WebP image.');
  requireThat(sourceTypes.includes(data.source), 422, 'Choose an image source.');
  const name = typeof data.name === 'string' && data.name.trim();
  requireThat(name && name.length <= 120, 422, 'Enter an image name up to 120 characters.');
  const _id = createHash('sha256').update(file.buffer).digest('hex');
  const existing = await CreativeAsset.findById(_id).lean();
  if (existing) return existing;
  let display, thumbnail, fallback;
  try {
    const source = sharp(file.buffer, { limitInputPixels: 28_000_000, failOn: 'truncated' });
    const metadata = await source.metadata();
    if (metadata.pages > 1 || !metadata.width || !metadata.height) throw new Error('Invalid image');
    const oriented = source.autoOrient();
    [display, thumbnail, fallback] = await Promise.all([
      oriented.clone().resize(1920, 1920, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 86 }).toBuffer({ resolveWithObject: true }),
      oriented.clone().resize(800, 800, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 83 }).toBuffer({ resolveWithObject: true }),
      oriented.clone().resize(1440, 1440, { fit: 'inside', withoutEnlargement: true })
        .png({ compressionLevel: 9, palette: true, quality: 95 }).toBuffer(),
    ]);
  } catch {
    requireThat(false, 415, 'Choose a readable static image under 28 megapixels.');
  }
  const token = '.creative/' + randomUUID();
  const key = token + '-display.webp', thumbnailKey = token + '-small.webp', originalKey = token + '.' + extension;
  const stored = [];
  try {
    for (const [path, bytes] of [[originalKey, file.buffer], [key, display.data], [thumbnailKey, thumbnail.data], [token + '-fallback.png', fallback]]) {
      await media.write(path, bytes);
      stored.push(path);
    }
    return await CreativeAsset.create({
      _id, name, key, thumbnailKey, originalKey, source: data.source, actor,
      width: display.info.width, height: display.info.height, thumbnailWidth: thumbnail.info.width,
      originalBytes: file.size, optimizedBytes: display.data.length + thumbnail.data.length + fallback.length,
    });
  } catch (error) {
    // A network error can leave the status of the insert unknown.
    const confirmed = await CreativeAsset.findById(_id).lean().catch(() => undefined);
    if (confirmed?.key !== key && confirmed !== undefined) await Promise.allSettled(stored.map(path => media.remove(path)));
    if (confirmed) return confirmed;
    throw error;
  }
}

async function checkedDraft(data) {
  const imageIds = [...new Set([data.image, data.mobileImage, data.photo].filter(Boolean))];
  const [assets, product, category] = await Promise.all([
    CreativeAsset.countDocuments({ _id: { $in: imageIds } }),
    data.product && Product.exists({ _id: data.product }),
    data.category && Category.exists({ _id: data.category }),
  ]);
  requireThat(assets === imageIds.length, 422, 'Choose saved media from Creative Studio.');
  requireThat(!data.product || product, 422, 'Choose a product from the store catalogue.');
  requireThat(!data.category || category, 422, 'Choose an existing store category.');
  return data;
}

async function storefrontCreative(res) {
  const rows = await CreativeDesign.find(active()).sort({ startsAt: -1, approvedAt: -1, _id: -1 })
    .select('placement category image mobileImage title endsAt').lean();
  const images = await CreativeAsset.find({ _id: { $in: rows.flatMap(row => [row.image, row.mobileImage].filter(Boolean)) } })
    .select('width height thumbnailWidth').lean();
  const urls = new Map(images.map(asset => [asset._id, imageUrls(creativeRoot, asset)]));
  const result = { hero: null, sia: null, categories: {} };
  for (const row of rows) {
    if (!urls.has(row.image)) continue;
    const output = { title: row.title, ...urls.get(row.image), mobile: urls.get(row.mobileImage), endsAt: row.endsAt };
    if (row.placement === 'category') result.categories[row.category] ??= output;
    else result[row.placement] ??= output;
  }
  res.json(result);
}

function serveAsset(media, privateFile) {
  return async (req, res) => {
    const { id, variant } = req.params;
    if (!assetId.test(id) || !['display', 'thumb', 'fallback', ...(privateFile ? ['original'] : [])].includes(variant)) return res.sendStatus(404);
    if (!privateFile && !await CreativeDesign.exists({ ...active(), $or: [{ image: id }, { mobileImage: id }] })) return res.sendStatus(404);
    const asset = await CreativeAsset.findById(id).lean();
    if (!asset) return res.sendStatus(404);
    const key = { display: asset.key, thumb: asset.thumbnailKey, original: asset.originalKey,
      fallback: asset.key.replace(/-display\.webp$/, '-fallback.png') }[variant];
    await media.serve(res, key, { privateFile, revocable: !privateFile });
  };
}

export function creativeRoutes(media) {
  const router = Router();
  const guard = allow(...MANAGEMENT);
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 2, parts: 4 } });
  const prefix = '/admin/creative';
  router.get('/creative', (_req, res) => storefrontCreative(res));
  router.get('/creative/assets/:id/:variant', serveAsset(media, false));
  router.use(prefix, guard);
  router.get(prefix + '/assets/:id/:variant', serveAsset(media, true));
  router.get(prefix + '/assets', async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
    const page = Math.min(10000, Math.max(1, parseInt(req.query.page, 10) || 1));
    const source = sourceTypes.includes(req.query.source) ? req.query.source : '';
    const filter = { ...(query && { name: new RegExp(escapeRegex(query), 'i') }), ...(source && { source }) };
    const [items, total] = await Promise.all([
      CreativeAsset.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * 24).limit(24).lean(),
      CreativeAsset.countDocuments(filter),
    ]);
    const ids = items.map(item => item._id);
    const references = await CreativeDesign.find({ $or: [{ image: { $in: ids } }, { mobileImage: { $in: ids } }, { photo: { $in: ids } }] })
      .select('title image mobileImage photo placement startsAt endsAt canvaUrl').lean();
    res.json({
      total, page, items: items.map(asset => ({
        ...listAsset(asset), uses: references.filter(row => row.image === asset._id || row.mobileImage === asset._id || row.photo === asset._id)
          .map(({ title, placement, startsAt, endsAt, canvaUrl, image, mobileImage }) => ({
            title, placement: image === asset._id || mobileImage === asset._id ? placement : 'source photo', startsAt, endsAt, canvaUrl,
          })),
      })),
    });
  });
  router.post(prefix + '/assets', limit(60_000, 12, 'Image upload limit reached.'), upload.single('image'), async (req, res) => {
    try {
      const asset = await uploadAsset(req.file, req.body, media, req.user.id);
      res.status(201).json(listAsset(asset));
    } catch (error) {
      await CreativeEvent.create({ operation: 'upload-failed', actor: req.user.id }).catch(() => {});
      throw error;
    }
  });
  router.get(prefix + '/designs', async (_req, res) => {
    res.json(await CreativeDesign.find().sort({ updatedAt: -1, _id: -1 }).limit(200).lean());
  });
  router.post(prefix + '/designs', validateBody(draft), async (req, res) => {
    res.status(201).json(await CreativeDesign.create({ ...await checkedDraft(req.validatedBody), actor: req.user.id }));
  });
  router.put(prefix + '/designs/:id', validateBody(draft), async (req, res) => {
    requireThat(objectId.test(req.params.id), 404, 'Design not found.');
    const data = await checkedDraft(req.validatedBody);
    const unset = Object.fromEntries(['product', 'category', 'canvaUrl', 'image', 'mobileImage', 'photo'].filter(key => !(key in data)).map(key => [key, 1]));
    const row = await CreativeDesign.findOneAndUpdate({ _id: req.params.id, placement: 'draft' },
      { $set: data, $unset: unset }, { returnDocument: 'after', runValidators: true });
    requireThat(row, 409, 'Only drafts can be edited. Duplicate or unpublish the design first.');
    res.json(row);
  });
  router.post(prefix + '/designs/:id/approve', validateBody(approval), async (req, res) => {
    requireThat(objectId.test(req.params.id), 404, 'Design not found.');
    const { placement: target, startsAt, endsAt } = req.validatedBody;
    requireThat(Date.parse(endsAt) > Date.now(), 422, 'The campaign end must be in the future.');
    const result = await transaction(async session => {
      const row = await CreativeDesign.findOne({ _id: req.params.id, placement: 'draft' }).session(session);
      requireThat(row?.image, 409, 'Save the draft and attach artwork first.');
      requireThat(target !== 'category' || row.category, 422, 'Choose an existing store category.');
      row.set({ placement: target, startsAt, endsAt, approvedAt: new Date() });
      await row.save({ session });
      await audit(req.user.id, 'approve', 'creative', row.id, { placement: target, startsAt, endsAt }, session);
      return row;
    });
    res.json(result);
  });
  router.post(prefix + '/designs/:id/unpublish', async (req, res) => {
    requireThat(objectId.test(req.params.id), 404, 'Design not found.');
    const result = await transaction(async session => {
      const row = await CreativeDesign.findByIdAndUpdate(req.params.id,
        { $set: { placement: 'draft' }, $unset: { startsAt: 1, endsAt: 1, approvedAt: 1 } },
        { returnDocument: 'after', session });
      requireThat(row, 404, 'Design not found.');
      await audit(req.user.id, 'unpublish', 'creative', row.id, {}, session);
      return row;
    });
    res.json(result);
  });
  router.post(prefix + '/events', limit(60_000, 30, 'Creative activity limit reached.'), validateBody(event), async (req, res) => {
    await CreativeEvent.create({ ...req.validatedBody, actor: req.user.id });
    res.sendStatus(204);
  });
  return router;
}

export async function creativeMetrics() {
  const [size, designs, activeCampaigns, operations, lastExport] = await Promise.all([
    CreativeAsset.aggregate([{ $group: { _id: null, assets: { $sum: 1 }, originalBytes: { $sum: '$originalBytes' },
      optimizedBytes: { $sum: '$optimizedBytes' } } }]),
    CreativeDesign.countDocuments(),
    CreativeDesign.countDocuments(active()),
    CreativeEvent.aggregate([{ $group: { _id: '$operation', count: { $sum: 1 } } }]),
    CreativeEvent.findOne({ operation: { $in: ['poster-export', 'enhancement-export'] } }).sort({ createdAt: -1 }).select('createdAt').lean(),
  ]);
  const { assets = 0, originalBytes = 0, optimizedBytes = 0 } = size[0] || {};
  const totals = Object.fromEntries(operations.map(row => [row._id, row.count]));
  return { assets, designs, originalBytes, optimizedBytes, activeCampaigns, lastExport: lastExport?.createdAt ?? null,
    posterExports: totals['poster-export'] || 0, enhancementExports: totals['enhancement-export'] || 0,
    mediaErrors: totals['upload-failed'] || 0, exportErrors: totals['export-failed'] || 0,
    canva: { mode: 'manual-import', applicationRequests: 0, allowance: null } };
}
