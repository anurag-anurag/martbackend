import { STOCK } from '../auth.js';
import { reportFailure } from '../utils/operational-log.js';
import { publicId } from '../domain.js';
import { notify } from '../notifications.js';
import * as v from '../validation.js';
import { afterStock, openPackStock } from '../services/stock-movements.js';
import { readInventory,recordMovement } from '../services/inventory.js';

export const listInventory=async (req,res)=>{
  const product=req.query.product?v.validate(v.id,req.query.product):undefined;
  res.json(await readInventory(product));
};
export const addMovement=async (req,res)=>{
  const line=v.validate(v.stock,req.body);
  const result=await recordMovement(line,req.user.id);
  await afterStock(req, [line.product]);
  if (line.type === 'adjustment' && line.quantity >= 25000) await notify(req.app.get('io'), {
    key: 'adjustment:' + publicId(), kind: 'stock-adjustment', title: 'Large stock adjustment',
    message: line.quantity / 1000 + ' units · ' + line.reason, roles: STOCK, severity: 'warning',
  }).catch(reportFailure('inventory notifications'));
  res.status(201).json(result);
};
export const openPack=async (req,res)=>{
  const data=v.validate(v.openPack,req.body);
  const result=await openPackStock(data,req.user.id);
  await afterStock(req,[data.product]);
  res.status(201).json(result);
};
