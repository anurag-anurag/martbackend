import { embedded, model } from './schema.js';

const video = embedded({ id: String, title: String, channel: String });
const expiry = [{ expiresAt: 1 }, { expireAfterSeconds: 0 }];

export const ProductVideoCache = model('ProductVideoCache', {
  _id: String,
  expiresAt: { type: Date, required: true },
  nextLookupAt: { type: Date, required: true },
  lease: String,
  items: { type: [video], default: [] },
}, [expiry]);

export const YouTubeDailyQuota = model('YouTubeDailyQuota', {
  _id: String,
  searches: { type: Number, default: 0 },
  detailLookups: { type: Number, default: 0 },
  blocked: { type: Boolean, default: false },
  expiresAt: { type: Date, required: true },
}, [expiry]);
