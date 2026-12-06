import { indianMobile } from '../../Shared/shopping.mjs';
import { Payment, Sale, ShoppingRequest, StoreSettings } from '../models.js';
import { requireThat } from '../domain.js';
import { requestedState,liveRequestStates } from '../constants/experience.js';
import { verifiedCustomer } from '../auth.js';
import { requestAccessDigest,requestDeadline } from './shopping-requests.js';

export async function billScope(req) {
  const account=await verifiedCustomer(req);
  const number=account&&indianMobile(req.session.verifiedMobile);
  const filters=[];
  if(number)filters.push({'buyer.mobile':{$in:['+91'+number,'91'+number,number,'0'+number]}},
    {customer:account.id,'buyer.mobile':{$in:['',null]}});
  if(req.session.billDevice)filters.push({billDevice:req.session.billDevice});
  return filters.length?{$or:filters}:{_id:null};
}

export async function getOwnedRequest(req,code) {
  const account=await verifiedCustomer(req);
  const access=req.get('x-shopping-access');
  const scope=[];
  if(account)scope.push({customer:account.id});
  if(req.session?.billDevice)scope.push({billDevice:req.session.billDevice});
  if(typeof access==='string'&&/^[\w-]{43}$/.test(access))scope.push({
    accessDigest:requestAccessDigest(access),accessExpiresAt:{$gt:new Date()},
  });
  requireThat(scope.length,404,'Shopping document is unavailable.');
  const row=await ShoppingRequest.findOne({code,$or:scope}).lean();
  requireThat(row,404,'Shopping document is unavailable.');
  return row;
}

export function requestDocument(row) {
  return {code:row.code,createdAt:row.createdAt,currency:row.currency||'INR',
    status:liveRequestStates.includes(row.status)&&requestDeadline(row)<=new Date()?'expired':requestedState(row.status),
    estimatedTotal:row.estimatedTotal,items:row.items.map(item=>({
      name:item.name,sellUnit:item.sellUnit,sellUnitName:item.sellUnitName,sellQuantity:item.sellQuantity,conversion:item.conversion,appliedOffer:item.appliedOffer,quantity:item.quantity,unitPrice:item.quotedUnit,total:item.quotedTotal,
    }))};
}

const listFields='number createdAt invoice.currency items.quantity total refunds.net refunds.tax';
const detailsFields='number createdAt invoice items.name items.variant items.unit items.sellUnit items.sellUnitName items.sellQuantity items.conversion items.appliedOffer items.quantity items.sellingPrice items.unitPrice items.originalUnit items.discount items.customerSavings items.net items.tax net tax total buyer.name refunds.net refunds.tax';
export function customerBill(sale,payments,details=false) {
  const refunded=(sale.refunds||[]).reduce((sum,row)=>sum+row.net+row.tax,0);
  const credit=(payments||[]).filter(row=>row.type==='sale'&&row.method==='credit').reduce((sum,row)=>sum+row.amount,0);
  const status=refunded&&refunded>=sale.total?'Refunded':refunded?'Partially refunded':credit?'Credit recorded':'Paid';
  return {_id:sale._id,number:sale.number,createdAt:sale.createdAt,currency:sale.invoice?.currency||'INR',
    count:sale.items.length,total:sale.total,refunded,status,...(details&&{
      store:sale.invoice?.name,
      items:sale.items.map(row=>({name:row.name,variant:row.variant,unit:row.unit,sellUnit:row.sellUnit,sellUnitName:row.sellUnitName,sellQuantity:row.sellQuantity,conversion:row.conversion,appliedOffer:row.appliedOffer,quantity:row.quantity,
        unitPrice:row.sellingPrice??row.unitPrice,discount:Math.max(row.discount||0,row.customerSavings||0),tax:row.tax,total:row.net+row.tax})),
      payments:payments.filter(row=>row.type==='sale').map(row=>({method:row.method,amount:row.amount})),
    })};
}

export async function listCustomerBills(filter,{page,limit}) {
  const [rows,total]=await Promise.all([
    Sale.find(filter).select(listFields).sort({createdAt:-1,_id:-1}).skip((page-1)*limit).limit(limit).lean(),
    Sale.countDocuments(filter),
  ]);
  const paymentRows=await Payment.find({sale:{$in:rows.map(row=>row._id)},type:'sale',method:'credit'}).select('sale method type amount').lean();
  const bySale=Map.groupBy(paymentRows,row=>String(row.sale));
  return {items:rows.map(row=>customerBill(row,bySale.get(String(row._id)))),total,page};
}

export async function ownedBill(filter, forPdf=false) {
  const query=Sale.findOne(filter);
  if(!forPdf)query.select(detailsFields);
  const sale=await query.lean();
  requireThat(sale,404,'Invoice is unavailable.');
  const payments=await Payment.find({sale:sale._id,type:'sale'}).select('type method amount').lean();
  return {sale,payments};
}

export async function shoppingDocumentContext(row) {
  const store=await StoreSettings.findOne({key:'store'}).select('name address phone currency').lean();
  return {data:requestDocument(row),store};
}
