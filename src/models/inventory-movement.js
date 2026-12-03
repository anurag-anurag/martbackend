import { oid, str, integer, req, model } from './schema.js';
import { MOVEMENTS } from '../constants/retail.js';

export const InventoryMovement = model(
  "InventoryMovement",
  {
    product: oid("Product", req),
    batch: oid("InventoryBatch"),
    variant: str(),
    type: str({ ...req, enum: MOVEMENTS }),
    delta: { type: Number, ...req, validate: Number.isSafeInteger },
    quantityAfter: integer(),
    cost: integer(),
    actor: oid("User"),
    reference: str(),
    reason: str(),
  },
  [[{ product: 1, createdAt: -1 }], [{ createdAt: -1 }]],
);
