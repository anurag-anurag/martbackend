import { model, oid, req, Schema, str, integer } from './schema.js';

export const CreativeAsset = model('CreativeAsset', {
  _id: str(req), name: str(req), key: str(req), thumbnailKey: str(req), originalKey: str(req),
  width: integer(req), height: integer(req), thumbnailWidth: integer(req), originalBytes: integer(req),
  optimizedBytes: integer(req), source: str(req), actor: oid('User', req),
});

export const CreativeDesign = model('CreativeDesign', {
  title: str(req), template: str(req), format: str(req), config: { type: Schema.Types.Mixed, default: {} },
  product: oid('Product'), category: oid('Category'), canvaUrl: str(), image: str(), mobileImage: str(), photo: str(),
  placement: str({ default: 'draft' }), startsAt: Date, endsAt: Date, approvedAt: Date, actor: oid('User', req),
}, [[{ placement: 1, startsAt: 1, endsAt: 1 }, {}]]);

export const CreativeEvent = model('CreativeEvent', {
  operation: str(req), actor: oid('User', req),
}, [[{ operation: 1, createdAt: -1 }, {}]]);
