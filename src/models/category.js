import { oid, str, integer, req, model } from './schema.js';

export const Category = model(
  "Category",
  {
    parent: oid("Category", { default: null }),
    name: str(req),
    nameHi: str(),
    slug: str({ ...req, unique: true }),
    description: str(),
    image: str(),
    icon: str({ default: "daily" }),
    sort: integer(),
    active: { type: Boolean, default: true },
  },
  [[{ parent: 1, active: 1, sort: 1 }]],
);
