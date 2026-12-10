import { z } from 'zod';
import { customerFor,verifiedCustomer } from '../auth.js';
import { getExperience } from '../services/experience.js';
import { requireThat } from '../domain.js';
import { id, quantity, required, string, validate } from '../validation.js';
import { readProfile, writeProfile, readCustomerAccount, updateCustomerAccount } from '../services/customer-profile.js';

const profile = z.object({
  favourites:z.array(id).max(100),shoppingList:z.array(id).max(100).optional(),recentlyViewed:z.array(id).max(30),
  shoppingItems:z.array(z.object({product:id,variant:string(40).default(''),sellUnit:string(36).default(''),quantity}).strict()).max(100).optional(),
}).strict();
const account = z.object({name:required(),phone:string(30).optional()}).strict();
async function current(req) {
  requireThat(!req.session?.shoppingMobile,403,'Saved profile data is unavailable for this shopping session.');
  const row = await customerFor(req.user);
  requireThat(row,404,'Customer profile was not found.');
  return row;
}
function visibleProfile(profile,policy) {
  return {...profile,...(!policy.favourites&&{favourites:[]}),...(!policy.recentlyViewed&&{recentlyViewed:[]}),...((policy.mode!=='shopping'||!policy.shoppingBag)&&{shoppingList:[],shoppingItems:[]})};
}
export async function getProfile(req,res) { res.json(visibleProfile(readProfile(await current(req)),await getExperience())); }
export async function putProfile(req,res) {
  const data=validate(profile,req.body);
  const policy=await getExperience();
  if(policy.mode!=='shopping') {
    requireThat(!data.shoppingList?.length && !data.shoppingItems?.length,403,'Shopping lists are disabled in Showroom Mode.');
    delete data.shoppingList;delete data.shoppingItems;
  }
  if(!policy.favourites)delete data.favourites;
  if(!policy.recentlyViewed)delete data.recentlyViewed;
  res.json(visibleProfile(await writeProfile(await current(req),data),policy));
}
export async function getAccount(req,res) {
  if(req.session.shoppingMobile)return res.json({name:req.session.shoppingName,phone:req.session.shoppingMobile});
  res.json(await readCustomerAccount(await current(req),!!await verifiedCustomer(req)));
}
export async function putAccount(req,res) {
  requireThat(!req.session.shoppingMobile,403,'Saved profile changes are unavailable for this shopping session.');
  await updateCustomerAccount(req.user.id,validate(account,req.body));
  res.status(204).end();
}

export async function getRequestContact(req,res) {
  if(req.session.shoppingMobile)return res.json({name:req.session.shoppingName,mobile:req.session.shoppingMobile});
  const row=await customerFor(req.user).select('+verifiedMobile');
  requireThat(row,404,'Customer profile was not found.');
  res.json({name:row.name,mobile:row.verifiedMobile||row.phone||''});
}
