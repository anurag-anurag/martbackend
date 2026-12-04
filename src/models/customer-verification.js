import { oid, str, integer, req, model } from './schema.js';

export const CustomerVerification = model('CustomerVerification', {
  reference: str({ ...req, unique: true }),
  browserDigest: str(req),
  mobile: str(req),
  purpose: str({ ...req, enum: ['register','login','change'] }),
  name: str(),
  customer: oid('Customer'),
  approvedBy: oid('User'),
  pinDigest: str(),
  attempts: integer(),
  expiresAt: { type: Date, ...req },
  consumedAt: Date,
}, [[{ expiresAt: 1 }, { expireAfterSeconds: 0 }], [{ mobile: 1, expiresAt: 1 }]]);
