import { Router } from 'express';
import { allow, MANAGEMENT, STOCK } from '../auth.js';
import { listInventory, addMovement, openPack, applyBatchMrp, updateVariantStocks } from '../controllers/inventory.js';
import { listSuppliers, createSupplier, updateSupplier } from '../controllers/suppliers.js';
import { listPurchases, createPurchase, changePurchaseStatus, listPurchasePayments, recordPurchasePayment } from '../controllers/purchases.js';

export const inventory = Router();

inventory.get('/admin/inventory', allow(...STOCK), listInventory);
inventory.post('/admin/inventory/movement', allow(...STOCK), addMovement);
inventory.post('/admin/inventory/open-pack', allow(...STOCK), openPack);
inventory.post('/admin/inventory/apply-mrp', allow(...STOCK), applyBatchMrp);
inventory.post('/admin/inventory/bulk-variants', allow(...STOCK), updateVariantStocks);
inventory.get('/admin/suppliers', allow(...STOCK), listSuppliers);
inventory.post('/admin/suppliers', allow(...STOCK), createSupplier);
inventory.put('/admin/suppliers/:id', allow(...STOCK), updateSupplier);
inventory.get('/admin/purchases', allow(...STOCK), listPurchases);
inventory.post('/admin/purchases', allow(...STOCK), createPurchase);
inventory.post('/admin/purchases/:id/:action', allow(...STOCK), changePurchaseStatus);
inventory.get('/admin/purchases/:id/payments', allow(...MANAGEMENT), listPurchasePayments);
inventory.post('/admin/purchases/:id/payments', allow(...MANAGEMENT), recordPurchasePayment);
