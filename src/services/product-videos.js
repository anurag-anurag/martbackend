import { randomUUID } from 'node:crypto';
import { recordEvent, recordMetric } from '../developer/telemetry.js';
import { ProductVideoCache, YouTubeDailyQuota } from '../models/product-video-cache.js';
import { playbackCandidate, videoIdPattern, videoProfile } from './product-video-rules.js';

const minute = 60_000;
const day = 24 * 60 * minute;
const quotaErrors = new Set(['dailyLimitExceeded', 'dailyLimitExceededUnreg', 'quotaExceeded', 'QUOTA_EXCEEDED', 'DAILY_LIMIT_EXCEEDED']);
const pacific = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });
const empty = { items: [] };

export const quotaDate = now => pacific.format(now);

async function initialise(collection, id, values) {
  try {
    await collection.updateOne({ _id: id }, { $setOnInsert: values }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
}

export async function reserveYouTubeLookup(config, now = new Date()) {
  const id = quotaDate(now);
  const searches = Math.min(90, config.YOUTUBE_SEARCH_DAILY_QUOTA ?? 100);
  const details = Math.min(10000, config.YOUTUBE_DATA_DAILY_QUOTA ?? 10000);
  if (!searches || !details) return null;
  await initialise(YouTubeDailyQuota, id, { expiresAt: new Date(now.getTime() + 35 * day) });
  const result = await YouTubeDailyQuota.updateOne(
    { _id: id, blocked: { $ne: true }, searches: { $lt: searches }, detailLookups: { $lt: details } },
    { $inc: { searches: 1, detailLookups: 1 } },
  );
  return result.modifiedCount ? id : null;
}

async function requestYouTube(method, params, key) {
  const started = performance.now();
  const url = new URL('https://www.googleapis.com/youtube/v3/' + method);
  url.search = new URLSearchParams(params);
  try {
    const response = await fetch(url, {
      headers: { 'X-Goog-Api-Key': key }, signal: AbortSignal.timeout(6000), redirect: 'error',
    });
    const payload = await response.json();
    if (response.ok && Array.isArray(payload.items)) return { items: payload.items };
    const reasons = [...(payload.error?.errors || []), ...(payload.error?.details || [])].map(entry => entry.reason);
    return { failed: true, quota: reasons.some(reason => quotaErrors.has(reason)) };
  } catch {
    return { failed: true, quota: false };
  } finally {
    recordMetric('youtube', method === 'search' ? 'search.list' : 'videos.list', { value: performance.now() - started });
  }
}

async function discover(profile, config, bucket) {
  const region = config.YOUTUBE_REGION || 'IN';
  const result = await requestYouTube('search', {
    part: 'snippet', type: 'video', maxResults: '12', videoEmbeddable: 'true', videoSyndicated: 'true',
    safeSearch: 'strict', regionCode: region, q: profile.query, fields: 'items(id/videoId)',
  }, config.YOUTUBE_API_KEY);
  if (result.failed) {
    recordEvent('youtube', result.quota ? 'provider-quota-exhausted' : 'search-failed', 'warning');
    recordMetric('youtube', 'discovery-failed');
    if (result.quota) await YouTubeDailyQuota.updateOne({ _id: bucket }, { $set: { blocked: true } });
    return { items: [], retry: 5 * minute };
  }
  const ids = [...new Set(result.items.map(item => item.id?.videoId).filter(id => videoIdPattern.test(id)))];
  if (!ids.length) return { items: [], retry: 2 * day };
  const checked = await requestYouTube('videos', {
    part: 'snippet,status,contentDetails', id: ids.join(','),
    fields: 'items(id,snippet(title,channelTitle,description,liveBroadcastContent),status(privacyStatus,uploadStatus,embeddable,madeForKids),contentDetails(regionRestriction,contentRating))',
  }, config.YOUTUBE_API_KEY);
  if (checked.failed) {
    recordEvent('youtube', checked.quota ? 'provider-quota-exhausted' : 'metadata-failed', 'warning');
    recordMetric('youtube', 'discovery-failed');
    if (checked.quota) await YouTubeDailyQuota.updateOne({ _id: bucket }, { $set: { blocked: true } });
    return { items: [], retry: 5 * minute };
  }
  const items = checked.items.map(row => playbackCandidate(row, profile, region)).filter(Boolean)
    .sort((first, second) => second.score - first.score).slice(0, 3)
    .map(({ id, title, channel }) => ({ id, title, channel }));
  recordMetric('youtube', items.length ? 'discovery-success' : 'discovery-no-match');
  return { items, retry: items.length ? 7 * day : 2 * day };
}

export async function productVideos(product, variant, config) {
  if (!config.YOUTUBE_API_KEY) return empty;
  const profile = videoProfile(product, variant, config.YOUTUBE_REGION || 'IN');
  if (!profile) return empty;
  const { key } = profile;
  const now = new Date();
  const cached = await ProductVideoCache.findById(key).lean();
  if (cached?.nextLookupAt > now) {
    recordMetric('youtube', cached.lease ? 'cache-pending' : 'cache-hit');
    return { items: cached.items, ...(cached.lease ? { pending: true } : {}) };
  }
  recordMetric('youtube', 'cache-miss');
  if (!cached) await initialise(ProductVideoCache, key, { nextLookupAt: now, expiresAt: new Date(now.getTime() + day) });
  const lease = randomUUID();
  const lock = await ProductVideoCache.updateOne({ _id: key, nextLookupAt: { $lte: now } }, {
    $set: { lease, nextLookupAt: new Date(now.getTime() + 22_000), items: [] },
  });
  if (!lock.modifiedCount) {
    const other = await ProductVideoCache.findById(key).lean();
    return { items: other?.items || [], ...(other?.lease ? { pending: true } : {}) };
  }
  let data = { items: [], retry: 10 * minute };
  try {
    const bucket = await reserveYouTubeLookup(config, now);
    if (bucket) data = await discover(profile, config, bucket);
  } finally {
    const time = Date.now();
    await ProductVideoCache.updateOne({ _id: key, lease }, {
      $set: { items: data.items, expiresAt: new Date(time + 8 * day), nextLookupAt: new Date(time + data.retry) },
      $unset: { lease: 1 },
    });
  }
  return { items: data.items };
}
