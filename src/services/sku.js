import { variantSkuPrefix } from '../../Shared/pricing.mjs';
import { Counter, Product } from '../models.js';

export const SKU_COUNTER_KEY = 'product-sku';

export function formatSku(sequence) {
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new Error('SKU sequence must be a positive integer.');
  }
  return 'SGS-' + String(sequence).padStart(3, '0');
}

export function parseSgsSequence(sku) {
  if (typeof sku !== 'string') return 0;
  const match = /^SGS-(\d+)$/i.exec(sku.trim());
  if (!match) return 0;
  const sequence = Number(match[1]);
  return Number.isSafeInteger(sequence) && sequence > 0 ? sequence : 0;
}

async function maxExistingSgsSequence(session) {
  const query = Product.find({ sku: /^SGS-\d+$/i }).select('sku').lean();
  if (session) query.session(session);
  const rows = await query;
  let max = 0;
  for (const row of rows) {
    const sequence = parseSgsSequence(row.sku);
    if (sequence > max) max = sequence;
  }
  return max;
}

export async function ensureSkuCounter(session) {
  const maxExisting = await maxExistingSgsSequence(session);
  const options = { upsert: true, returnDocument: 'after', ...(session && { session }) };
  try {
    return await Counter.findOneAndUpdate(
      { key: SKU_COUNTER_KEY },
      { $max: { seq: maxExisting }, $setOnInsert: { key: SKU_COUNTER_KEY } },
      options,
    ).lean();
  } catch (error) {
    if (error?.code === 11000) {
      return Counter.findOneAndUpdate(
        { key: SKU_COUNTER_KEY },
        { $max: { seq: maxExisting } },
        { returnDocument: 'after', ...(session && { session }) },
      ).lean();
    }
    throw error;
  }
}

export async function syncSkuCounterFor(sku, session) {
  const sequence = parseSgsSequence(sku);
  if (!sequence) return null;
  const options = { upsert: true, returnDocument: 'after', ...(session && { session }) };
  try {
    return await Counter.findOneAndUpdate(
      { key: SKU_COUNTER_KEY },
      { $max: { seq: sequence }, $setOnInsert: { key: SKU_COUNTER_KEY } },
      options,
    ).lean();
  } catch (error) {
    if (error?.code === 11000) {
      return Counter.findOneAndUpdate(
        { key: SKU_COUNTER_KEY },
        { $max: { seq: sequence } },
        { returnDocument: 'after', ...(session && { session }) },
      ).lean();
    }
    throw error;
  }
}

export async function previewNextSku() {
  const counter = await ensureSkuCounter();
  let next = (counter?.seq || 0) + 1;
  while (await Product.exists({ sku: formatSku(next) })) {
    next += 1;
  }
  return { sku: formatSku(next), sequence: next };
}

export function assignVariantSkus(parentSku, variantType, existingRow, incomingVariants = []) {
  const existingByKey = new Map((existingRow?.variants || []).map(v => [v.key, v]));
  const escaped = String(parentSku || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const seqPattern = new RegExp(`^${escaped}-[A-Z](\\d+)$`, 'i');
  let seq = existingRow?.variantSeq || 0;
  for (const v of existingRow?.variants || []) {
    const m = seqPattern.exec(v.sku || '');
    if (m) seq = Math.max(seq, Number(m[1]));
  }
  for (const v of incomingVariants) {
    const m = seqPattern.exec(v.sku || '');
    if (m) seq = Math.max(seq, Number(m[1]));
  }
  const usedSkus = new Set([
    ...(existingRow?.variants || []).map(v => v.sku).filter(Boolean),
    ...incomingVariants.map(v => v.sku).filter(Boolean),
  ]);
  const mapped = incomingVariants.map((variant, index) => {
    const prev = existingByKey.get(variant.key);
    let sku = prev?.sku || variant.sku || '';
    if (!sku && parentSku) {
      const prefix = variantSkuPrefix(variant.variantType || variantType);
      do {
        seq += 1;
        sku = `${parentSku}-${prefix}${String(seq).padStart(2, '0')}`;
      } while (usedSkus.has(sku));
      usedSkus.add(sku);
    }
    return {
      ...variant,
      sku: sku ? sku.toUpperCase() : '',
      sortOrder: variant.sortOrder ?? index,
      active: variant.active !== false && !variant.archived,
      archived: !!variant.archived,
    };
  });
  return { variants: mapped, variantSeq: seq };
}

export async function allocateNextSku(session) {
  for (;;) {
    const counter = await Counter.findOneAndUpdate(
      { key: SKU_COUNTER_KEY },
      { $inc: { seq: 1 } },
      { returnDocument: 'after', upsert: true, ...(session && { session }) },
    ).lean();
    const candidate = formatSku(counter.seq);
    const existsQuery = Product.exists({ sku: candidate });
    if (session) existsQuery.session(session);
    if (!await existsQuery) return candidate;
  }
}
