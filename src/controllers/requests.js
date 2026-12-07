import { billDeviceFor,SALES } from '../auth.js';
import { Session } from '../models.js';
import { reportFailure } from '../utils/operational-log.js';
import { notify } from '../notifications.js';
import { appendCustomerRequestItems, createShoppingRequest, validateBag, getPublicRequest, staffRequests, retrieveRequest,cancelShoppingRequest,requestHistory,requestRecord, updateAdminRequestItems } from '../services/shopping-requests.js';
import * as v from '../validation.js';
import { z } from 'zod';
import { maskedMobile } from '../../Shared/shopping.mjs';

const reference=z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8,32}$/);
export const createRequest=async (req,res)=>{
  const data=v.validate(v.shopping,req.body);
  let shopper;
  if(req.session?.shoppingMobile){
    let billDevice=req.session.billDevice;
    if(!billDevice){
      billDevice=billDeviceFor(req,res,req.user,req.session.shoppingMobile,req.app.get('whatsappConfig'));
      await Session.updateOne({_id:req.session.id},{$set:{billDevice}});
    }
    shopper={name:req.session.shoppingName,phone:req.session.shoppingMobile,billDevice};
  }
  const {ticket:row,staffEstimate,contact}=await createShoppingRequest(data,req.user,req.app.get('zone'),shopper);
  const name=contact.name||'Guest Customer';
  await notify(req.app.get('io'),{key:'request:'+row.code,kind:'shopping-request',title:'New shopping request',
    customerName:name,maskedMobile:maskedMobile(contact.mobile),customerKind:contact.kind,
    message:name,requestCode:row.code,productCount:row.productCount,estimatedTotal:staffEstimate,roles:SALES}).catch(reportFailure('shopping request notification'));
  res.status(201).json(row);
};
export const updateCustomerRequestItems=async (req,res)=>{
  const {items}=v.validate(v.shoppingItems,req.body);
  const {ticket:row,staffEstimate,contact}=await appendCustomerRequestItems(req,v.validate(reference,req.params.code),items,req.app.get('zone'));
  const name=contact.name||'Guest Customer';
  await notify(req.app.get('io'),{key:'request:'+row.code+':'+Date.now(),kind:'shopping-request',title:'Shopping request updated',
    customerName:name,maskedMobile:maskedMobile(contact.mobile),customerKind:contact.kind,
    message:name,requestCode:row.code,productCount:row.productCount,estimatedTotal:staffEstimate,roles:SALES}).catch(reportFailure('shopping request update notification'));
  res.json(row);
};
export const updateRequestItems=async (req,res)=>{
  const {items}=v.validate(v.shoppingItems,req.body);
  res.json(await updateAdminRequestItems(v.validate(v.id,req.params.id),items,req.user.id,req.app.get('zone')));
};
export const requestStatus=async (req,res)=>res.json(await getPublicRequest(v.validate(reference,req.params.code),req.experience));
export const listRequests=async (req,res)=>res.json(await staffRequests({code:req.query.code?v.validate(reference,req.query.code):undefined,q:v.validate(v.string(120).optional(),req.query.q)}));
export const retrieve=async (req,res)=>res.json(await retrieveRequest({code:v.validate(reference,req.body.code),actor:req.user.id,zone:req.app.get('zone')}));
export const processRequest=async (req,res)=>res.json(await retrieveRequest({id:v.validate(v.id,req.params.id),processing:true,actor:req.user.id,zone:req.app.get('zone')}));
export const cancelRequest=async (req,res)=>{
  await cancelShoppingRequest(v.validate(v.id,req.params.id),req.user.id);
  res.status(204).end();
};

const historyQuery=z.object({q:v.string(120).optional(),status:z.enum(['pending','retrieved','processing','completed','cancelled','expired']).optional(),
  page:z.coerce.number().int().min(1).max(200).default(1),limit:z.coerce.number().int().min(1).max(100).default(25)});
export const listRequestHistory=async(req,res)=>res.json(await requestHistory(v.validate(historyQuery,req.query)));
export const getRequestRecord=async(req,res)=>res.json(await requestRecord(v.validate(v.id,req.params.id)));

export const checkBag=async(req,res)=>{
  const {items}=v.validate(v.shopping,req.body);
  await validateBag(items,req.user,req.app.get('zone'));
  res.status(204).end();
};
