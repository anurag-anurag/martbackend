import { oid, str, integer, req, embedded, model } from './schema.js';

const purchaseLine = embedded({
  product: oid("Product", req),
  variant: str(),
  sellUnit: str(),
  quantity: integer(req),
  unitCost: integer(req),
  batch: str(),
  manufacturedAt: Date,
  expiresAt: Date,
});

export const Purchase = model(
  "Purchase",
  {
    supplier: oid("Supplier", req),
    invoice: str(),
    status: str({
      enum: ["ordered", "received", "cancelled"],
      default: "ordered",
    }),
    lines: [purchaseLine],
    total: integer(),
    receivedAt: Date,
    dueAt: Date,
    actor: oid("User"),
  },
  [[{ supplier: 1, status: 1, createdAt: -1 }], [{ dueAt: 1, status: 1 }]],
);
