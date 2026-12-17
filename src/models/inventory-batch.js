import { oid, str, integer, req, embedded, model } from './schema.js';

export const InventoryBatch = model(
  "InventoryBatch",
  {
    product: oid("Product", req),
    variant: str({ default: "" }),
    code: str(req),
    manufacturedAt: Date,
    expiresAt: Date,
    quantity: integer(),
    mrp: integer({ default: undefined }),
    price: integer({ default: undefined }),
    packs: { type: [embedded({ unitKey: str(req), count: integer() })], default: undefined },
    purchase: oid("Purchase"),
    supplier: oid("Supplier"),
  },
  [
    [{ product: 1, variant: 1, expiresAt: 1, createdAt: 1 }],
    [{ expiresAt: 1, quantity: 1 }],
  ],
);
