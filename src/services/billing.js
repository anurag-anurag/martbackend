import { Sale } from '../models.js';
import { requireThat } from '../domain.js';
import { keepInvoiceSafe } from '../receipts.js';
import * as v from '../validation.js';
import { internationalMobile } from '../../Shared/whatsapp.mjs';
import { billEditDeadline, isBillEditable } from './bill-edit.js';
import { deliveryView } from './whatsapp.js';

export const saleContactPaths=[{path:'customer',select:'name phone'},{path:'request',select:'contact'}];

export function viewSale(data,user,availability) {
  const visible=user.role==='Cashier'?keepInvoiceSafe(data):{...data};
  const contact=data.request?.contact;
  if(!visible.buyer)visible.buyer={name:data.customer?.name||contact?.name||(data.request?'Guest Customer':'Walk-in Customer'),
    mobile:internationalMobile(contact?.mobile||data.customer?.phone)};
  if(data.customer?._id)visible.customer=data.customer._id;
  if(data.request?._id)visible.request=data.request._id;
  delete visible.whatsapp;
  delete visible.billDevice;
  return {
    ...visible,
    editable: isBillEditable(data),
    editDeadline: billEditDeadline(data),
    delivery:deliveryView(data,availability),
  };
}

export const readSale = async (req,contacts=false) => {
  const query=Sale.findById(v.validate(v.id,req.params.id));
  if(contacts)query.populate(saleContactPaths);
  const row=await query.lean();
  requireThat(row,404,'Sale not found.');
  return row;
};
