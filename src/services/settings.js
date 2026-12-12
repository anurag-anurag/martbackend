import { Expense, Payment, Purchase, Sale, StoreSettings } from '../models.js';
import { audit,transaction } from '../db.js';
import { requireThat } from '../domain.js';

import { brandingOf,storeDisplayName } from './branding.js';
import { experienceOf } from './experience.js';

export const unitPricingDefaults = Object.freeze({
  multiUnitSelling: true,
  autoPackConversion: true,
  autoQuantityOffers: true,
  showPackSavings: true,
  showOfferSuggestions: true,
  customerUnitSelection: true,
});

export function unitPolicyOf(row) {
  const current = row?.unitPricing?.toObject?.() || row?.unitPricing;
  return { ...unitPricingDefaults, ...current };
}

export async function storeSettings() {
  const row = await StoreSettings.findOne({key:'store'}).lean();
  return row && { ...row, name: storeDisplayName(row.name) };
}
export async function publicStoreSettings() {
  const row=await storeSettings();
  const {name,logo,address,phone,currency,demo,taxEnabled}=row;
  const experience=experienceOf(row);
  const unitPricing=unitPolicyOf(row);
  const branding={...brandingOf(row),taglineConfigured:typeof row.branding?.tagline==='string'};
  return {name,logo,address,phone,currency,demo,taxEnabled,theme:experience.theme,locale:experience.language,kioskMinutes:experience.inactivityMinutes,branding,notificationDefaults:row.notificationDefaults,experience,unitPricing};
}
export async function updateSettings(actor,data) {
  return transaction(async session => {
    const row=await StoreSettings.findOne({key:'store'}).session(session);
    if(data.currency && data.currency!==row.currency) {
      for(const model of [Sale,Purchase,Expense,Payment]) requireThat(!await model.exists({}).session(session),409,'Currency can be changed before the first financial entry.');
    }
    row.set(data);
    if (data.name !== undefined) row.name = storeDisplayName(row.name);
    await row.save({session});
    await audit(actor,'update','settings','store',{fields:Object.keys(data)},session);
    return { ...row.toObject(), name: storeDisplayName(row.name) };
  });
}
