import { indianMobile } from '../../Shared/shopping.mjs';
import { Customer, Payment, Sale, ShoppingRequest, StoreSettings } from '../models.js';
import { requireThat } from '../domain.js';
import { requestedState,liveRequestStates } from '../constants/experience.js';
import { verifiedCustomer } from '../auth.js';
import { ownedRequestScope, requestDeadline } from './shopping-requests.js';

export async function billScope(req) {
  const filters=[];
  if(req.user?.role==='Customer'){
    const account=await Customer.findOne({user:req.user.id,status:{$ne:'archived'}}).select('_id phone verifiedMobile').lean()
      || await verifiedCustomer(req);
    const number=indianMobile(req.session?.verifiedMobile||req.session?.shoppingMobile||account?.verifiedMobile||account?.phone);
    if(number)filters.push({'buyer.mobile':{$in:['+91'+number,'91'+number,number,'0'+number]}});
    if(account)filters.push({customer:account._id});
  }
  if(req.session?.billDevice)filters.push({billDevice:req.session.billDevice});
  return filters.length?{$or:filters}:{_id:null};
}

export async function getOwnedRequest(req,code) {
  const scope=await ownedRequestScope(req);
  requireThat(scope.length,404,'Shopping document is unavailable.');
  const row=await ShoppingRequest.findOne({code,$or:scope}).lean();
  requireThat(row,404,'Shopping document is unavailable.');
  return row;
}

export function requestDocument(row) {
  return {code:row.code,createdAt:row.createdAt,currency:row.currency||'INR',
    status:liveRequestStates.includes(row.status)&&requestDeadline(row)<=new Date()?'expired':requestedState(row.status),
    estimatedTotal:row.estimatedTotal,originalTotal:row.originalTotal,totalSavings:row.totalSavings,items:row.items.map(item=>{
      const disc=Math.max(item.quotedDiscount||0,item.quotedSavings||0);
      const qtyUnits=Math.max(1,(item.sellQuantity??item.quantity)/1000);
      const originalUnit=item.quotedMrp||(disc>0?item.quotedUnit+Math.round(disc/qtyUnits):item.quotedUnit);
      return {
        name:item.name,variant:item.variant||'',variantSku:item.variantSku||'',variantName:item.variantName||'',variantType:item.variantType||'',variantShadeNumber:item.variantShadeNumber||'',variantColor:item.variantColor||'',variantFinish:item.variantFinish||'',variantSize:item.variantSize||'',variantAttributes:item.variantAttributes||[],variantImage:item.variantImage||'',sellUnit:item.sellUnit,sellUnitName:item.sellUnitName,sellQuantity:item.sellQuantity,conversion:item.conversion,appliedOffer:item.appliedOffer,quantity:item.quantity,unitPrice:item.quotedUnit,originalUnit,discount:disc,total:item.quotedTotal,
      };
    })};
}

const listFields='number createdAt invoice.currency items.quantity total refunds.net refunds.tax';
const detailsFields='number createdAt invoice items.name items.sku items.variant items.variantSku items.variantName items.variantType items.variantShadeNumber items.variantColor items.variantFinish items.variantSize items.variantAttributes items.variantImage items.unit items.sellUnit items.sellUnitName items.sellQuantity items.conversion items.appliedOffer items.quantity items.sellingPrice items.unitPrice items.originalUnit items.discount items.customerSavings items.net items.tax net tax total buyer.name refunds.net refunds.tax';
export function customerBill(sale,payments,details=false) {
  const refunded=(sale.refunds||[]).reduce((sum,row)=>sum+row.net+row.tax,0);
  const credit=(payments||[]).filter(row=>row.type==='sale'&&row.method==='credit').reduce((sum,row)=>sum+row.amount,0);
  const status=refunded&&refunded>=sale.total?'Refunded':refunded?'Partially refunded':credit?'Credit recorded':'Paid';
  const totalDiscount=details?sale.items.reduce((sum,row)=>sum+Math.max(row.discount||0,row.customerSavings||0),0):0;
  return {_id:sale._id,number:sale.number,createdAt:sale.createdAt,currency:sale.invoice?.currency||'INR',
    count:sale.items.length,total:sale.total,refunded,status,...(details&&{
      store:sale.invoice?.name,
      totalDiscount,
      mrpTotal:sale.items.reduce((sum,row)=>{
        const disc=Math.max(row.discount||0,row.customerSavings||0);
        const unit=row.sellingPrice??row.unitPrice;
        const qtyUnits=Math.max(1,(row.sellQuantity??row.quantity)/1000);
        const orig=row.originalUnit||(disc>0?unit+Math.round(disc/qtyUnits):unit);
        return sum+Math.max(Math.round(orig*qtyUnits),row.net+row.tax+disc);
      },0),
      items:sale.items.map(row=>{
        const disc=Math.max(row.discount||0,row.customerSavings||0);
        const unit=row.sellingPrice??row.unitPrice;
        const qtyUnits=Math.max(1,(row.sellQuantity??row.quantity)/1000);
        const originalUnit=row.originalUnit||(disc>0?unit+Math.round(disc/qtyUnits):unit);
        return {name:row.name,sku:row.sku||'',variant:row.variant,variantSku:row.variantSku||'',variantName:row.variantName||'',variantType:row.variantType||'',variantShadeNumber:row.variantShadeNumber||'',variantColor:row.variantColor||'',variantFinish:row.variantFinish||'',variantSize:row.variantSize||'',variantAttributes:row.variantAttributes||[],variantImage:row.variantImage||'',unit:row.unit,sellUnit:row.sellUnit,sellUnitName:row.sellUnitName,sellQuantity:row.sellQuantity,conversion:row.conversion,appliedOffer:row.appliedOffer,quantity:row.quantity,
          unitPrice:unit,originalUnit,discount:disc,tax:row.tax,total:row.net+row.tax};
      }),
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
