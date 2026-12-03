import { Expense, Payment, Purchase, Sale, StoreSettings } from '../models.js';
import { audit,transaction } from '../db.js';
import { requireThat } from '../domain.js';

import { brandingOf } from './branding.js';
import { experienceOf } from './experience.js';

export async function storeSettings() {
  return StoreSettings.findOne({key:'store'}).lean();
}
export async function publicStoreSettings() {
  const row=await storeSettings();
  const {name,logo,address,phone,currency,demo,taxEnabled}=row;
  const experience=experienceOf(row);
  const branding={...brandingOf(row),taglineConfigured:typeof row.branding?.tagline==='string'};
  return {name,logo,address,phone,currency,demo,taxEnabled,theme:experience.theme,locale:experience.language,kioskMinutes:experience.inactivityMinutes,branding,notificationDefaults:row.notificationDefaults,experience};
}
export async function updateSettings(actor,data) {
  return transaction(async session => {
    const row=await StoreSettings.findOne({key:'store'}).session(session);
    if(data.currency && data.currency!==row.currency) {
      for(const model of [Sale,Purchase,Expense,Payment]) requireThat(!await model.exists({}).session(session),409,'Currency can be changed before the first financial entry.');
    }
    row.set(data);
    await row.save({session});
    await audit(actor,'update','settings','store',{fields:Object.keys(data)},session);
    return row;
  });
}
