import { Schema, oid, str, req, model } from './schema.js';

export const AuditLog = model(
  "AuditLog",
  {
    actor: oid("User"),
    action: str(req),
    entity: str(req),
    target: str(),
    details: Schema.Types.Mixed,
  },
  [[{ createdAt: -1 }], [{ entity: 1, target: 1 }]],
);
