import mongoose, { Schema } from 'mongoose';

function model(name, fields, indexes = []) {
  const schema = new Schema(fields, { timestamps: true, strict: 'throw', autoCreate: false, autoIndex: false });
  indexes.forEach(([keys, settings]) => schema.index(keys, settings));
  return mongoose.model(name, schema);
}

const ttl = [{ expiresAt: 1 }, { expireAfterSeconds: 0 }];
export const DeveloperIdentity = model('DeveloperIdentity', {
  _id: String, email: String, passwordHash: String, mfaSecret: String, lastStep: Number,
  generation: String, failed: Number, lockedUntil: Date,
});
export const DeveloperInvite = model('DeveloperInvite', {
  _id: String, email: String, tokenHash: String, mfaSecret: String, expiresAt: Date,
}, [ttl]);
export const DeveloperSession = model('DeveloperSession', {
  _id: String, publicId: String, generation: String, expiresAt: Date, verifiedAt: Date,
}, [ttl, [{ generation: 1, publicId: 1 }, { unique: true }]]);
export const DeveloperMetric = model('DeveloperMetric', {
  _id: String, kind: String, hour: Date, name: String, lane: String, device: String,
  count: Number, sum: Number, bytes: Number, bins: { type: Map, of: Number }, slots: [Number], visitors: [Number], expiresAt: Date,
}, [ttl, [{ kind: 1, hour: -1 }, {}]]);
export const DeveloperEvent = model('DeveloperEvent', {
  _id: String, source: String, category: String, severity: String, count: Number, requestId: String,
  resolved: { type: Boolean, default: false }, expiresAt: Date,
}, [ttl, [{ updatedAt: -1 }, {}], [{ source: 1, updatedAt: -1 }, {}]]);
export const DeveloperAiDay = model('DeveloperAiDay', {
  _id: String, used: { type: Number, default: 0 }, requests: { type: Number, default: 0 },
  succeeded: { type: Number, default: 0 }, failed: { type: Number, default: 0 },
  timeouts: { type: Number, default: 0 }, limited: { type: Number, default: 0 },
  fallback: { type: Number, default: 0 }, input: { type: Number, default: 0 }, output: { type: Number, default: 0 },
  measured: { type: Number, default: 0 }, duration: { type: Number, default: 0 }, expiresAt: Date,
  cooldownUntil: Date,
}, [ttl]);
export const DeveloperNote = model('DeveloperNote', { title: String, content: String }, [[{ updatedAt: -1 }, {}]]);
export const DeveloperReport = model('DeveloperReport', {
  _id: String, kind: String, title: String, rows: [Schema.Types.Mixed], expiresAt: Date,
}, [ttl, [{ kind: 1, createdAt: -1 }, {}]]);
export const developerModels = [DeveloperIdentity, DeveloperInvite, DeveloperSession, DeveloperMetric, DeveloperEvent, DeveloperAiDay, DeveloperNote, DeveloperReport];
export const initializeDeveloperModels = () => Promise.all(developerModels.map(collection => collection.createIndexes()));
