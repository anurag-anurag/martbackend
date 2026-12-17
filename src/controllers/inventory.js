import { STOCK } from '../auth.js';
import { reportFailure } from '../utils/operational-log.js';
import { publicId } from '../domain.js';
import { notify } from '../notifications.js';
import * as v from '../validation.js';
import { afterStock, openPackStock } from '../services/stock-movements.js';
import { readInventory, recordMovement, syncBatchMrp, bulkUpdateVariantStock } from '../services/inventory.js';

export const listInventory=async (req,res)=>{
  const product=req.query.product?v.validate(v.id,req.query.product):undefined;
  res.json(await readInventory(product));
};
export const addMovement=async (req,res)=>{
  const line=v.validate(v.stock,req.body);
  const result=await recordMovement(line,req.user.id);
  await afterStock(req, [line.product]);
  const io = req.app.get('io');
  if (result?.mrpNotice) {
    const { productName, oldMrp, newMrp, oldStockQty, mode } = result.mrpNotice;
    const msgText = mode === 'fifo-new' && oldStockQty > 0
      ? `${productName} · New MRP ₹${(newMrp / 100).toFixed(2)} added (Old ₹${(oldMrp / 100).toFixed(2)} sells first · ${oldStockQty / 1000} remaining)`
      : `${productName} · MRP updated ₹${(oldMrp / 100).toFixed(2)} → ₹${(newMrp / 100).toFixed(2)}`;
    await notify(io, {
      key: 'mrp-updated:' + line.product + ':' + Date.now(),
      kind: 'mrp-updated',
      title: 'Product MRP updated',
      productId: line.product,
      message: msgText,
      roles: STOCK,
      severity: 'info',
    }).catch(reportFailure('inventory notifications'));
  }
  if (line.type === 'adjustment' && line.quantity >= 25000) await notify(io, {
    key: 'adjustment:' + publicId(), kind: 'stock-adjustment', title: 'Large stock adjustment',
    message: line.quantity / 1000 + ' units · ' + (line.reason || 'Stock adjustment'), roles: STOCK, severity: 'warning',
  }).catch(reportFailure('inventory notifications'));
  res.status(201).json(result);
};
export const openPack=async (req,res)=>{
  const data=v.validate(v.openPack,req.body);
  const result=await openPackStock(data,req.user.id);
  await afterStock(req,[data.product]);
  res.status(201).json(result);
};
export const applyBatchMrp=async (req,res)=>{
  const data=v.validate(v.applyBatchMrp,req.body);
  const result=await syncBatchMrp(data,req.user.id);
  if (result.oldMrp !== result.newMrp) {
    await notify(req.app.get('io'), {
      key: 'mrp-updated:' + data.product + ':' + Date.now(),
      kind: 'mrp-updated',
      title: 'Product MRP updated',
      productId: data.product,
      message: `${result.productName} · MRP updated ₹${(result.oldMrp / 100).toFixed(2)} → ₹${(result.newMrp / 100).toFixed(2)}`,
      roles: STOCK,
      severity: 'info',
    }).catch(reportFailure('inventory notifications'));
  }
  res.json(result);
};
export const updateVariantStocks=async (req,res)=>{
  const data=v.validate(v.bulkVariantStock,req.body);
  const result=await bulkUpdateVariantStock(data,req.user.id);
  await afterStock(req,[data.product]);
  const io=req.app.get('io');
  for(const notice of result.mrpNotices||[]){
    await notify(io,{
      key:'mrp-updated:'+data.product+':'+Date.now()+':'+Math.random(),
      kind:'mrp-updated',
      title:'Product MRP updated',
      productId:data.product,
      message:`${result.productName} · MRP updated ₹${(notice.oldMrp/100).toFixed(2)} → ₹${(notice.newMrp/100).toFixed(2)}`,
      roles:STOCK,
      severity:'info',
    }).catch(reportFailure('inventory notifications'));
  }
  res.json(result);
};
