import { z } from 'zod';
import { requireThat } from '../domain.js';
import { renderInvoice, renderShoppingSummary } from '../receipts.js';
import { id, validate } from '../validation.js';
import { verifiedCustomer } from '../services/customer-verification.js';
import { customerBill, getOwnedRequest, listCustomerBills, ownedBill, requestDocument, shoppingDocumentContext } from '../services/customer-bills.js';

const reference=z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8,32}$/);
const paging=z.object({page:z.coerce.number().int().min(1).max(10000).default(1),limit:z.coerce.number().int().min(1).max(30).default(15)});
const privateResponse=res=>res.set('Cache-Control','private, no-store');
async function billOwner(req) {
  const row=await verifiedCustomer(req);
  requireThat(row,403,'Verify your mobile number to access saved bills.');
  return row;
}
const requestOf=req=>getOwnedRequest(req,validate(reference,req.params.code));

export async function requestDocuments(req,res) {
  const row=await requestOf(req);
  const base=requestDocument(row);
  if(row.status==='completed'&&row.sale){
    const {sale,payments}=await ownedBill({_id:row.sale,request:row._id});
    base.invoice=customerBill(sale,payments,true);
  }
  privateResponse(res).json(base);
}

export async function shoppingSummary(req,res) {
  const row=await requestOf(req);
  const {data,store}=await shoppingDocumentContext(row);
  requireThat(['pending','retrieved','processing'].includes(data.status),409,'This request no longer has a pending shopping summary.');
  await renderShoppingSummary(privateResponse(res),data,store,row.contact?.name,row.qrIssued,req.app.get('zone'));
}

export async function requestInvoice(req,res) {
  const row=await requestOf(req);
  requireThat(row.status==='completed'&&row.sale,409,'This request does not have a completed sale yet.');
  const {sale,payments}=await ownedBill({_id:row.sale,request:row._id},true);
  renderInvoice(privateResponse(res),sale,payments,req.app.get('zone'),{customerView:true});
}

export async function customerInvoices(req,res) {
  privateResponse(res).json(await listCustomerBills(await billOwner(req),validate(paging,req.query)));
}

export async function customerInvoiceDetail(req,res) {
  const account=await billOwner(req);
  const {sale,payments}=await ownedBill({_id:validate(id,req.params.id),customer:account.id});
  privateResponse(res).json(customerBill(sale,payments,true));
}

export async function customerInvoicePdf(req,res) {
  const account=await billOwner(req);
  const {sale,payments}=await ownedBill({_id:validate(id,req.params.id),customer:account.id},true);
  renderInvoice(privateResponse(res),sale,payments,req.app.get('zone'),{customerView:true});
}
