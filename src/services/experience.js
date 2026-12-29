import { shoppingControls } from '../../Shared/shopping.mjs';
import { StoreSettings } from '../models/store-settings.js';
import { experienceDefaults } from '../constants/experience.js';
import { audit,transaction } from '../db.js';

export function experienceOf(row) {
  const current=row?.customerExperience?.toObject?.() || row?.customerExperience;
  return { ...experienceDefaults,theme:row?.theme || 'system',language:row?.locale || 'en',inactivityMinutes:row?.kioskMinutes ?? 0,...current };
}
export const readExperienceSettings = () => StoreSettings.findOne({key:'store'})
  .select('customerExperience theme locale kioskMinutes unitPricing').lean();
export const getExperience = async () => experienceOf(await readExperienceSettings());
export async function updateExperience(actor,value) {
  await transaction(async session=>{
    const fields=Object.fromEntries(Object.entries(value).map(([key,value])=>['customerExperience.'+key,value]));
    await StoreSettings.updateOne({key:'store'},{$set:fields},{session});
    await audit(actor,'update','customer-experience','store',{mode:value.mode,qrCheckout:value.qrCheckout},session);
  });
  return getExperience();
}

export async function updateShoppingControls(actor,{shoppingEnabled,...controls}) {
  const mode=shoppingEnabled===undefined?undefined:shoppingEnabled?'shopping':'showroom';
  return transaction(async session=>{
    const fields=Object.fromEntries(Object.entries({...controls,...(mode&&{mode})}).map(([key,value])=>['customerExperience.'+key,value]));
    const row=await StoreSettings.findOneAndUpdate({key:'store'},{$set:fields},{session,returnDocument:'after'}).lean();
    await audit(actor,'update','customer-shopping-controls','store',{mode,changed:Object.keys(controls)},session);
    return shoppingControls(experienceOf(row));
  });
}
