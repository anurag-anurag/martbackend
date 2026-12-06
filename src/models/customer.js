import { oid, str, integer, req, embedded, model } from './schema.js';

export const Customer = model(
  "Customer",
  {
    user: oid("User", { unique: true, sparse: true }),
    name: str(req),
    email: str(),
    phone: str(),
    emailKey: str({ select: false, unique: true, sparse: true }),
    phoneKey: str({ select: false, unique: true, sparse: true }),
    verifiedMobile: str({ select: false, unique: true, sparse: true }),
    mobileVerifiedAt: Date,
    address: str({ select: false }),
    notes: str({ select: false }),
    source: str({ enum: ["website", "in-store", "guest", "legacy"], default: "legacy" }),
    status: str({ enum: ["active", "archived"], default: "active" }),
    archivedAt: Date,
    createdBy: oid("User"),
    favourites: [oid("Product")],
    shoppingList: [oid("Product")],
    shoppingItems: [embedded({product:oid("Product",req),variant:str({default:""}),sellUnit:str({default:""}),quantity:integer({min:1})})],
    recentlyViewed: [oid("Product")],
  },
  [[{ name: 1 }], [{ status: 1, name: 1, _id: 1 }]],
);
