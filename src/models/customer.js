import { oid, str, integer, req, embedded, model } from './schema.js';

export const Customer = model(
  "Customer",
  {
    user: oid("User", { unique: true, sparse: true }),
    name: str(req),
    email: str(),
    phone: str(),
    favourites: [oid("Product")],
    shoppingList: [oid("Product")],
    shoppingItems: [embedded({product:oid("Product",req),variant:str({default:""}),quantity:integer({min:1})})],
    recentlyViewed: [oid("Product")],
  },
  [[{ name: 1 }]],
);
