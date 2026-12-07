import { indianMobile } from '../../Shared/shopping.mjs';
import { Customer, Product, Sale, User } from '../models.js';
import { audit, transaction } from '../db.js';
import { requireThat } from '../domain.js';
import { validateUnit } from '../inventory.js';
import { contactValues, ensureUniqueContact } from './customer-records.js';
import { internationalMobile } from '../../Shared/whatsapp.mjs';

export function readProfile(row) {
  const shoppingItems = row.shoppingItems?.length ? row.shoppingItems : row.shoppingList.map(product => ({ product,variant:'',quantity:1000 }));
  return { favourites:row.favourites,shoppingList:row.shoppingList,recentlyViewed:row.recentlyViewed,shoppingItems };
}
export async function writeProfile(row,{ shoppingItems, ...lists }) {
  const ids = [...new Set([...Object.values(lists).flat(),...(shoppingItems || []).map(item => item.product)])];
  const products = await Product.find({ _id:{ $in:ids },status:'active' }).select('_id name unit variants').lean();
  const byId = new Map(products.map(product => [String(product._id),product]));
  for (const [key,values] of Object.entries(lists)) row[key] = [...new Set(values)].filter(id => byId.has(id));
  if (shoppingItems) {
    const unique = new Map();
    for (const item of shoppingItems) {
      const product = byId.get(item.product);
      if (!product) continue;
      validateUnit(product,item.quantity,item.variant);
      unique.set(item.product + ':' + item.variant,item);
    }
    row.shoppingItems = [...unique.values()];
    row.shoppingList = [...new Set(row.shoppingItems.map(item => String(item.product)))];
  } else if (lists.shoppingList) {
    const active = new Set(row.shoppingList.map(String));
    row.shoppingItems = row.shoppingItems.filter(item => active.has(String(item.product)));
  }
  await row.save();
  return readProfile(row);
}
export async function readCustomerAccount(row, verified) {
  const mobile=indianMobile(row.verifiedMobile||row.phone);
  const match={$or:[{customer:row._id},...(mobile?[{'buyer.mobile':{$in:['+91'+mobile,'91'+mobile,mobile,'0'+mobile]}}]:[])]};
  const sales = verified ? await Sale.find(match).select('number createdAt total invoice.currency items.name items.quantity items.unit').sort({createdAt:-1}).limit(100).lean() : [];
  return { name:row.name,email:row.email,phone:row.phone || '',mobileVerified:verified,sales };
}
export async function updateCustomerAccount(actor,data) {
  await transaction(async session => {
    const row = await Customer.findOne({user:actor}).select('+phoneKey +verifiedMobile').session(session);
    requireThat(row,404,'Customer profile was not found.');
    await User.updateOne({_id:actor,role:'Customer'},{$set:{name:data.name}},{session});
    const contact=contactValues(data);
    if(data.phone===(row.phone||'')||data.phone===undefined){delete contact.phone;delete contact.phoneKey;}
    else {
      requireThat(!row.verifiedMobile,409,'Contact the store to update the mobile number on this account.');
      requireThat(!data.phone||internationalMobile(data.phone),422,'Enter a valid mobile number.');
    }
    await ensureUniqueContact(contact,session,row.id);
    row.set(contact);
    await row.save({session});
    await audit(actor,'profile-edit','user',actor,{},session);
  });
}
