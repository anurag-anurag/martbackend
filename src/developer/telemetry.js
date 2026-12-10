import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import mongoose from 'mongoose';
import { z } from 'zod';
import { DeveloperEvent, DeveloperMetric } from './models.js';

const hourMs = 3_600_000;
const buckets = [10, 25, 50, 100, 200, 350, 500, 800, 1200, 2000, 3500, 5000, 10000, 30000, 120000];
const events = ['page', 'active', 'product', 'category', 'search', 'search-product', 'search-category', 'bag', 'video-start', 'video-error', 'js-error', 'asset-error', 'webgl-error'];
const measurements = ['ttfb', 'fcp', 'lcp', 'inp', 'cls', 'navigation', 'script', 'css', 'image', 'startup', 'route', 'longtask', 'gallery', 'three', 'sia', 'youtube', 'fps', 'draw-calls', 'triangles', 'geometries', 'textures'];
const shortId = z.string().regex(/^[a-f0-9]{24}$/);
const beacon = z.object({
  session: z.string().regex(/^[a-f0-9]{32}$/), visitor: z.string().regex(/^[a-f0-9]{32}$/).optional(), device: z.enum(['phone', 'tablet', 'desktop']),
  browser: z.enum(['Chromium', 'Firefox', 'Safari', 'Other']),
  events: z.array(z.object({ type: z.enum(events), item: shortId.optional() }).strict()).max(18),
  metrics: z.array(z.object({ name: z.enum(measurements), value: z.number().min(0).max(2_000_000) }).strict()).max(24),
}).strict();
let enabled = false, retention = 30, pending = new Map(), writing, dropped = 0;
const minuteTraffic = new Map();

export function enableTelemetry(config) {
  enabled ||= config.DEVELOPER_ENABLED === 'true' && config.DEVELOPER_TELEMETRY === 'true';
  retention = config.DEVELOPER_RETENTION_DAYS ?? 30;
}

export function recordMetric(kind, name, { lane = '', device = '', value = 0, bytes = 0, slot, visitorSlot } = {}) {
  if (!enabled) return;
  const hour = Math.floor(Date.now() / hourMs) * hourMs;
  const id = [hour, kind, lane, device, name].join('|');
  let row = pending.get(id);
  if (!row) {
    if (pending.size >= 3000) { dropped++; return; }
    row = { hour: new Date(hour), kind, lane, device, name, count: 0, sum: 0, bytes: 0, bins: {}, slots: new Set(), visitors: new Set() };
    pending.set(id, row);
  }
  row.count++;
  row.sum += value;
  row.bytes += bytes;
  const bucket = buckets.find(boundary => value <= boundary) ?? buckets.at(-1);
  row.bins[bucket] = (row.bins[bucket] || 0) + 1;
  if (slot !== undefined) row.slots.add(slot);
  if (visitorSlot !== undefined) row.visitors.add(visitorSlot);
}

export function flushTelemetry() {
  if (writing || !pending.size || mongoose.connection.readyState !== 1) return writing;
  const batch = pending;
  pending = new Map();
  writing = (async () => {
    try {
      await DeveloperMetric.collection.bulkWrite([...batch].map(([_id, row]) => {
        const { count, sum, bytes, bins, slots, visitors, ...metadata } = row;
        const increments = Object.fromEntries(Object.entries(bins).map(([name, value]) => ['bins.' + name, value]));
        return { updateOne: { filter: { _id }, upsert: true, update: {
          $setOnInsert: { ...metadata, expiresAt: new Date(+row.hour + retention * 24 * hourMs) },
          $inc: { count, sum, bytes, ...increments },
          ...((slots.size || visitors.size) && { $addToSet: {
            ...(slots.size && { slots: { $each: [...slots] } }), ...(visitors.size && { visitors: { $each: [...visitors] } }),
          } }),
        } } };
      }), { ordered: false });
    } catch { dropped += [...batch.values()].reduce((sum, item) => sum + item.count, 0); }
  })().finally(() => { writing = undefined; });
  return writing;
}

export async function writeEvent(source, category, severity, requestId) {
  const hour = Math.floor(Date.now() / hourMs);
  const id = [hour, source, category, severity].join('|');
  const update = {
    $setOnInsert: { source, category, severity, expiresAt: new Date(Date.now() + retention * 24 * hourMs) },
    $inc: { count: 1 },
    $set: { resolved: false, ...(requestId && /^[a-f\d-]{36}$/i.test(requestId) && { requestId }) },
  };
  try { await DeveloperEvent.updateOne({ _id: id }, update, { upsert: true }); }
  catch (error) {
    if (error.code !== 11000) throw error;
    await DeveloperEvent.updateOne({ _id: id }, update);
  }
}

export function recordEvent(source, category, severity, requestId) {
  if (!enabled && source !== 'security') return;
  void writeEvent(source, category, severity, requestId).catch(() => { dropped++; });
}

export function monitorRequests(config) {
  enableTelemetry(config);
  return (req, res, next) => {
    if (!enabled) return next();
    const started = performance.now();
    const path = req.path;
    const scope = path.match(/^\/api(?:\/v1)?\/(catalog|auth|admin|inventory|sales|reports|staff|customer|notifications|settings|sia|generation|whatsapp)\b/)?.[1];
    const developer = /^\/api\/developer(?:\/|$)/.test(path);
    const api = /^\/api(?:\/|$)/.test(path);
    const asset = /^\/(?:assets|uploads|media|startup)(?:\/|$)/.test(path);
    let recorded = false;
    const finish = cancelled => {
      if (recorded) return;
      recorded = true;
      const status = cancelled ? 499 : res.statusCode;
      if (developer && status < 400) return;
      const template = req.route?.path;
      const endpoint = developer ? 'developer' : asset ? 'static' : api ? (scope || 'api') +
        (typeof template === 'string' && /^\/[\w/:{}*-]{1,100}$/.test(template) ? ' ' + template : '') : 'document';
      const role = req.user?.role;
      const channel = developer ? 'developer' : role === 'Customer' ? 'customer' : role ? 'staff' : 'public';
      const method = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? req.method : 'OTHER';
      recordMetric('http', `${method} ${endpoint} ${status}`, { lane: channel, device: api ? 'api' : asset ? 'asset' : 'document',
        value: Math.min(120000, performance.now() - started), bytes: Number(res.get('Content-Length')) || 0 });
      if (!developer) {
        const minute = Math.floor(Date.now() / 60_000);
        minuteTraffic.set(minute, (minuteTraffic.get(minute) || 0) + 1);
        for (const key of minuteTraffic.keys()) if (key <= minute - 60) minuteTraffic.delete(key);
      }
      if (status >= 500 || [401, 403, 429].includes(status)) {
        recordEvent(developer ? 'security' : 'http', `http-${status}`, status >= 500 ? 'error' : 'warning', res.get('X-Request-Id'));
      }
    };
    res.once('finish', () => finish(false));
    res.once('close', () => finish(!res.writableFinished));
    next();
  };
}

export function acceptBrowserTelemetry(req, res) {
  if (!enabled) return res.sendStatus(204);
  const body = beacon.safeParse(req.body);
  if (!body.success) return res.status(400).json({ message: 'Invalid metrics.' });
  const { session, visitor, device, browser, events: actions, metrics } = body.data;
  const lane = req.user?.role === 'Customer' ? 'authenticated' : 'guest';
  // Only the bucket is stored. It is shared by many possible session IDs and rotates daily.
  const date = new Date().toISOString().slice(0, 10);
  const slot = createHash('sha256').update(date + session).digest().readUInt16BE() % 1024;
  const visitorSlot = visitor ? createHash('sha256').update('visitor:' + date + visitor).digest().readUInt16BE() % 1024 : undefined;
  for (const { type, item } of actions) {
    const name = item && ['product', 'category', 'search-product', 'search-category'].includes(type) ? `${type}:${item}` : type;
    recordMetric('traffic', name, { lane, device, slot: type === 'page' || type === 'active' ? slot : undefined, visitorSlot: type === 'page' ? visitorSlot : undefined });
    if (type === 'page') recordMetric('browser', browser, { lane, device });
    if (type.endsWith('-error')) recordEvent('browser', type, 'warning');
  }
  for (const { name, value } of metrics) recordMetric('performance', name, { device, value: name === 'cls' ? value * 1000 : value });
  res.sendStatus(204);
}

export function startTelemetryFlush(config) {
  if (config.DEVELOPER_TELEMETRY !== 'true' || config.DEVELOPER_ENABLED !== 'true') return () => {};
  const timer = setInterval(() => { void flushTelemetry(); }, 20_000);
  timer.unref();
  return () => { clearInterval(timer); return flushTelemetry(); };
}

export const telemetryState = () => ({ enabled, dropped, pending: pending.size, minutes: [...minuteTraffic].filter(([key]) => key > Math.floor(Date.now() / 60_000) - 60)
  .map(([minute, requests]) => ({ at: new Date(minute * 60_000), requests })) });

export function percentile(bins, count, fraction) {
  if (!count) return null;
  let cumulative = 0;
  for (const boundary of buckets) {
    cumulative += bins?.[boundary] || 0;
    if (cumulative >= Math.ceil(count * fraction)) return boundary;
  }
  return null;
}
