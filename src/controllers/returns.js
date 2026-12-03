import { MANAGEMENT } from '../auth.js';
import { reportFailure } from '../utils/operational-log.js';
import { notify } from '../notifications.js';
import { afterStock } from '../services/stock-movements.js';
import { refundSale } from '../services/refunds.js';
import * as v from '../validation.js';

export const createRefund = async (req,res) => {
  const id = v.validate(v.id, req.params.id);
  const data = v.validate(v.refund, req.body);
  const result=await refundSale(id,data,req.user.id);
  if(result.products.length){
    await afterStock(req,result.products);
    await notify(req.app.get('io'),{key:'refund:'+data.key,kind:'refund',title:'Refund recorded',message:'A sale return was recorded.',roles:MANAGEMENT}).catch(reportFailure('refund notification'));
  }
  const refund = result.refund.toObject();
  if (req.user.role === 'Cashier') {
    delete refund.cost;
    for (const item of refund.items) delete item.cost;
  }
  res.status(result.products.length ? 201 : 200).json(refund);
};
