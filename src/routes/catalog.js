import { browsing,customerExperience } from '../middlewares/experience.js';
import { Router } from 'express';
import { z } from 'zod';
import { productAiUsage } from '../services/product-ai-storage.js';
import { allow, STAFF, STOCK } from '../auth.js';
import { limit } from '../middlewares/http.js';
import { listCatalogueCategories, listCategories, createCategory, updateCategory, archiveCategory } from '../controllers/categories.js';
import { searchCatalogue, getCatalogueProduct, listProducts, getProduct, nextProductSku, scanProduct, exportProducts, importProducts, bulkProducts, createProduct, updateProduct, archiveProduct, deleteProduct, recoverProduct } from '../controllers/products.js';
import { speechAudio, translateAdminText } from '../controllers/speech.js';
import { productDescription } from '../services/product-specifications.js';

export const catalog = Router();

catalog.get('/catalog/categories', customerExperience,browsing,listCatalogueCategories);
const catalogueSearchLimit=limit(60000,120,'Too many searches. Try again shortly.',{skip:req=>!req.query.q});
const speechLimit=limit(60000,120,'Too many speech requests. Try again shortly.');
catalog.get('/catalog/speech', speechLimit, customerExperience, browsing, speechAudio);
catalog.get('/catalog/products', catalogueSearchLimit,customerExperience,browsing,searchCatalogue);
catalog.get('/catalog/products/:id', customerExperience,browsing,getCatalogueProduct);
catalog.get('/admin/categories', allow(...STAFF), listCategories);
catalog.get('/admin/translate', allow(...STAFF), translateAdminText);
catalog.post('/admin/categories', allow(...STOCK), createCategory);
catalog.put('/admin/categories/:id', allow(...STOCK), updateCategory);
catalog.delete('/admin/categories/:id', allow(...STOCK), archiveCategory);
catalog.get('/admin/products', allow(...STAFF), listProducts);
catalog.get('/admin/products/next-sku', allow(...STOCK), nextProductSku);
const productResearchInput = z.object({
  name:z.string().trim().max(160).default(''),brand:z.string().trim().max(70).default(''),
  size:z.string().trim().max(26).default(''),barcode:z.string().trim().regex(/^(?:|\d{8,14})$/).default(''),
  model:z.string().trim().max(40).default(''),variant:z.string().trim().max(70).default(''),
  shade:z.string().trim().max(45).default(''),quantity:z.string().trim().max(30).default(''),
  category:z.string().trim().max(90).default(''),
}).strict();
catalog.get('/admin/products/research/status', allow(...STOCK), async(req,res)=>{
  const config=req.app.get('productAiConfig');
  if(config?.PRODUCT_AI_ENABLED!=='true') return res.json({status:'disabled'});
  if(!config.PRODUCT_SERPAPI_KEY) return res.json({status:'setup-required'});
  const usage=await productAiUsage(config).catch(()=>null);
  return res.json({status:usage?.remaining===0?'quota':'ready',remaining:usage?.remaining??null});
});
catalog.post('/admin/products/research', allow(...STOCK), limit(60_000,10,'Too many product lookups. Try again shortly.'), async(req,res)=>{
  const input=productResearchInput.safeParse(req.body);
  if(!input.success) return res.status(400).json({message:'Enter a product name or an 8–14 digit barcode and valid variant details.'});
  const controller=new AbortController();
  res.on('close',()=>{if(!res.writableEnded)controller.abort();});
  const result=await productDescription(input.data,req.app.get('productAiConfig'),controller.signal);
  if(!controller.signal.aborted) res.json(result);
});
catalog.get('/admin/products/item/:id', allow(...STAFF), getProduct);
catalog.get('/admin/products/scan/:code', allow(...STAFF), scanProduct);
catalog.get('/admin/products.csv', allow(...STOCK), exportProducts);
catalog.post('/admin/products/import', allow(...STOCK), importProducts);
catalog.post('/admin/products/bulk', allow(...STOCK), bulkProducts);
catalog.post('/admin/products', allow(...STOCK), createProduct);
catalog.put('/admin/products/:id', allow(...STOCK), updateProduct);
catalog.delete('/admin/products/:id', allow(...STOCK), archiveProduct);
catalog.delete('/admin/products/:id/trash', allow(...STOCK), deleteProduct);
catalog.delete('/admin/products/:id/permanent', allow(...STOCK), deleteProduct);
catalog.post('/admin/products/:id/restore', allow(...STOCK), recoverProduct);
