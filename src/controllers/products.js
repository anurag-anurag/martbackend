import { STOCK } from '../auth.js';
import { reportFailure } from '../utils/operational-log.js';
import { z } from 'zod';
import { parse } from 'csv-parse/sync';
import { GenerationJob } from '../models/generation-job.js';
import { Customer, InventoryBatch, InventoryMovement, Notification, Product, Purchase, Sale } from '../models.js';
import { audit, transaction } from '../db.js';
import { escapeRegex, requireThat, sellableFilter } from '../domain.js';
import * as v from '../validation.js';
import { maybeQueueModel } from '../services/generation-queue.js';
import { notify,stockAlerts } from '../notifications.js';
import { activeProductFields, fields, querySchema, ensureProductFields, augment, saveProduct } from '../services/products.js';
import { allocateNextSku, ensureSkuCounter, previewNextSku, syncSkuCounterFor } from '../services/sku.js';
import { writeCSV } from '../utils/csv.js';
import { catalogue,catalogueItem } from '../services/catalogue-view.js';

export const searchCatalogue=async (req,res)=>{
  const controller=new AbortController();
  const closed=()=>controller.abort();
  res.once('close',closed);
  try {
    const result=await catalogue(v.validate(querySchema,req.query),req.experience,req.app.get('zone'),controller.signal);
    if(!controller.signal.aborted)res.json(result);
  } catch(error) {
    if(!controller.signal.aborted)throw error;
  } finally {res.removeListener('close',closed);}
};
export const getCatalogueProduct=async (req,res)=>res.json(await catalogueItem(v.validate(v.id,req.params.id),req.experience,req.app.get('zone')));

export const listProducts = async (req, res) => {
  const data = v.validate(querySchema, req.query);
  const filter = data.q ? { $or: ['sku','scanCodes','name','nameHi','brand','tags','searchKeywords'].map(field => ({ [field]: { $regex: escapeRegex(data.q), $options: 'i' } })) } : {};
  if (data.category) filter.category = data.category;
  if (data.photos==='only') filter.images={$regex:/^[/]uploads[/].+[.](?:jpg|jpeg|png|webp)$/i};
  if (req.query.status === 'active') filter.status = 'active';
  const visible = req.user.role === 'Cashier' ? activeProductFields : undefined;
  if (data.availability === 'in' || data.availability === 'out') {
    const pipeline = [
      { $match: filter },
      {
        $lookup: {
          from: InventoryBatch.collection.name,
          localField: '_id',
          foreignField: 'product',
          pipeline: [
            { $match: { quantity: { $gt: 0 }, ...sellableFilter() } },
            { $project: { quantity: 1 } },
          ],
          as: '_sellableBatches',
        },
      },
      { $set: { _available: { $sum: '$_sellableBatches.quantity' } } },
      { $match: data.availability === 'in' ? { _available: { $gt: 0 } } : { _available: { $lte: 0 } } },
    ];
    const projectStage = visible
      ? { $project: Object.fromEntries(visible.split(' ').map(field => [field, 1])) }
      : { $project: { _sellableBatches: 0, _available: 0 } };
    const [countResult, rows] = await Promise.all([
      Product.aggregate([...pipeline, { $count: 'total' }]),
      Product.aggregate([
        ...pipeline,
        { $sort: { name: 1, _id: 1 } },
        { $skip: (data.page - 1) * data.limit },
        { $limit: data.limit },
        projectStage,
      ]),
    ]);
    return res.json({ items: await augment(rows), total: countResult[0]?.total || 0 });
  }
  const rows = await Product.find(filter).select(visible).sort({ name: 1, _id: 1 }).skip((data.page - 1) * data.limit).limit(data.limit).lean();
  res.json({ items: await augment(rows), total: await Product.countDocuments(filter) });
};

export const getProduct = async (req,res) => {
  const row = await Product.findById(v.validate(v.id,req.params.id)).select(req.user.role === 'Cashier' ? activeProductFields : undefined).lean();
  requireThat(row,404,'Product not found.');
  res.json((await augment([row]))[0]);
};

export const nextProductSku = async (_req,res) => res.json(await previewNextSku());

export const scanProduct = async (req,res) => {
  const code = v.validate(v.required(60), req.params.code);
  const upper = code.toUpperCase();
  const row = await Product.findOne({ status: 'active', $or: [{ scanCodes: code }, { scanCodes: upper }, { sku: upper }] }).select(req.user.role === 'Cashier' ? activeProductFields : undefined).lean();
  requireThat(row, 404, 'Barcode or SKU not found.');
  const scannedVariantObj = (row.variants || []).find(variant => !variant.archived && variant.active !== false && (variant.barcode === code || variant.sku === upper));
  const scannedVariant = scannedVariantObj?.key || '';
  const scannedUnit = row.multiUnitEnabled
    ? (row.sellingUnits || []).find(unit => unit.active !== false && unit.barcode === code)?.key || ''
    : '';
  res.json({ ...(await augment([row]))[0], scannedVariant, scannedUnit });
};

export const exportProducts = async (_req,res) => {
  const products = await Product.find().limit(10000).lean();
  writeCSV(res, 'products', fields, products.map(product => fields.map(field => typeof product[field] === 'object' && Array.isArray(product[field]) ? JSON.stringify(product[field]) : product[field])));
};

export const importProducts = async (req,res) => {
  const { csv } = v.validate(z.object({ csv: z.string().min(1).max(900000) }), req.body);
  let rows;
  try {
    rows = parse(csv, {
      bom:true,skip_empty_lines:true,trim:true,max_record_size:18000,
      columns: names => {
        requireThat(names.every(name => fields.includes(name)) && new Set(names).size === names.length,400,'CSV headers must be recognized and unique.');
        return names;
      },
    });
  } catch (error) {
    requireThat(false, 400, error.message);
  }
  requireThat(rows.length > 0 && rows.length <= 500, 400, 'Import between 1 and 500 products.');
  const products = rows.map((row, i) => {
    try {
      for (const key of Object.keys(row)) {
        if (row[key] === '') delete row[key];
        else if (['purchasePrice','price','mrp','discount','tax','threshold','netQuantity'].includes(key)) row[key] = Number(row[key]);
        else if (['images','variants','sellingUnits','quantityRules','unitSettings','spinImages','tags','searchKeywords'].includes(key)) row[key] = JSON.parse(row[key]);
        else if (['featured','newArrival','inOffer','modelIllustrative','multiUnitEnabled','autoPackPricing','quantityOffersEnabled','sealedPackTracking'].includes(key) && ['true','false'].includes(row[key])) row[key] = row[key] === 'true';
      }
      return v.validate(v.product, row);
    } catch (error) {
      requireThat(false, 400, 'CSV row ' + (i + 2) + ' · ' + error.message);
    }
  });
  await ensureSkuCounter();
  const skus = await transaction(async session => {
    const created = [];
    for (const product of products) {
      const productFields = await ensureProductFields(product, session);
      if (!productFields.sku) productFields.sku = await allocateNextSku(session);
      else await syncSkuCounterFor(productFields.sku, session);
      const [row] = await Product.create([productFields], { session });
      created.push(row.sku);
    }
    await audit(req.user.id, 'import', 'product', '', { count: products.length }, session);
    return created;
  });
  req.app.get('io')?.of('/showroom').emit('catalogue:changed');
  res.status(201).json({ imported: products.length, skus });
};

export const bulkProducts = async (req,res) => {
  const { ids, status } = v.validate(z.object({ ids: z.array(v.id).min(1).max(100), status: z.enum(['active','archived','draft']) }), req.body);
  const count = await transaction(async session => {
    const result = await Product.updateMany({ _id: { $in: ids } }, { status }, { session });
    await audit(req.user.id, 'bulk-status', 'product', '', { ids, status }, session);
    return result.modifiedCount;
  });
  req.app.get('io')?.of('/showroom').emit('catalogue:changed');
  res.json({ updated: count });
};

const variantOpeningSchema = z.object({ variant: v.required(40), quantity: z.number().int().min(1).max(100_000_000) }).strict();
const variantStockUpdateSchema = z.object({ variant: v.required(40), quantity: z.number().int().min(0).max(100_000_000) }).strict();
const newProduct=v.product.safeExtend({opening:z.object({quantity:z.number().int().min(0).max(100_000_000).default(0),sellUnit:v.string(36).default(''),packs:v.packCountSchema,variantStocks:z.array(variantOpeningSchema).max(50).optional(),...v.batchFields}).strict().refine(value=>value.quantity>0||(value.packs?.some(p=>p.count>0))||(value.variantStocks?.length>0),'Opening stock needs a positive quantity.').optional()});
const editProduct=v.product.safeExtend({variantStocks:z.array(variantStockUpdateSchema).max(50).optional(),migrateParentStock:z.array(variantOpeningSchema).max(50).optional()});
export const createProduct=async (req,res)=>{
  const {opening,...data}=v.validate(newProduct,req.body);
  const created=await saveProduct(data,null,opening,req.user.id);
  await stockAlerts(req.app.get('io'),[created.id]).catch(reportFailure('product notifications'));
  await maybeQueueModel(req,created).catch(error=>console.error("Queue product preview:",error.name));
  res.status(201).json(created);
};
export const updateProduct=async (req,res)=>{
  const {variantStocks,migrateParentStock,...data}=v.validate(editProduct,req.body);
  const product=await saveProduct(data,v.validate(v.id,req.params.id),undefined,req.user.id,variantStocks,migrateParentStock);
  await stockAlerts(req.app.get('io'),[product.id]).catch(reportFailure('product notifications'));
  await maybeQueueModel(req,product).catch(error=>console.error("Queue product preview:",error.name));
  await notify(req.app.get('io'),{key:'product:'+product.id+':'+product.updatedAt.getTime(),kind:'product-updated',title:'Product updated',message:product.name,productId:product.id,roles:STOCK}).catch(reportFailure('product notifications'));
  res.json(product);
};

export const archiveProduct = async (req,res) => {
  const id = v.validate(v.id,req.params.id);
  await transaction(async session => {
    const row = await Product.findById(id).session(session);
    requireThat(row,404,'Product not found.');
    row.status = 'archived';
    await row.save({session});
    await audit(req.user.id,'archive','product',row.id,{},session);
  });
  req.app.get('io')?.of('/showroom').emit('catalogue:changed');
  res.status(204).end();
};

export const deleteProduct = async (req, res) => {
  const id = v.validate(v.id, req.params.id);
  await transaction(async session => {
    const row = await Product.findById(id).session(session);
    requireThat(row, 404, 'Product not found.');
    const [hasSales, hasPurchases] = await Promise.all([
      Sale.exists({ 'items.product': row._id }).session(session),
      Purchase.exists({ 'lines.product': row._id }).session(session),
    ]);
    requireThat(
      !hasSales && !hasPurchases,
      409,
      'Products with sales or purchase history cannot be deleted permanently. Use Archive instead to keep invoices accurate.',
    );
    await Promise.all([
      InventoryBatch.deleteMany({ product: row._id }).session(session),
      InventoryMovement.deleteMany({ product: row._id }).session(session),
      GenerationJob.deleteMany({ product: row._id }).session(session),
      Notification.deleteMany({ productId: row._id }).session(session),
      Customer.updateMany(
        {},
        {
          $pull: {
            favourites: row._id,
            shoppingList: row._id,
            recentlyViewed: row._id,
            shoppingItems: { product: row._id },
          },
        },
      ).session(session),
      Product.deleteOne({ _id: row._id }).session(session),
    ]);
    await audit(req.user.id, 'delete', 'product', row.id, { sku: row.sku, name: row.name }, session);
  });
  req.app.get('io')?.of('/showroom').emit('catalogue:changed');
  res.status(204).end();
};
