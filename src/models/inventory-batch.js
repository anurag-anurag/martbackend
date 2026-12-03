import { oid, str, integer, req, model } from './schema.js';

export const InventoryBatch = model(
  "InventoryBatch",
  {
    product: oid("Product", req),
    variant: str({ default: "" }),
    code: str(req),
    manufacturedAt: Date,
    expiresAt: Date,
    quantity: integer(),
    purchase: oid("Purchase"),
    supplier: oid("Supplier"),
  },
  [
    [{ product: 1, variant: 1, expiresAt: 1, createdAt: 1 }],
    [{ expiresAt: 1, quantity: 1 }],
  ],
);
