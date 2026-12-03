import { browsing,customerExperience } from '../middlewares/experience.js';
import { Router } from 'express';
import { allow, STAFF, STOCK } from '../auth.js';
import { limit } from '../middlewares/http.js';
import { listCatalogueCategories, listCategories, createCategory, updateCategory, archiveCategory } from '../controllers/categories.js';
import { searchCatalogue, getCatalogueProduct, listProducts, getProduct, scanProduct, exportProducts, importProducts, bulkProducts, createProduct, updateProduct, archiveProduct } from '../controllers/products.js';

export const catalog = Router();

catalog.get('/catalog/categories', customerExperience,browsing,listCatalogueCategories);
const catalogueSearchLimit=limit(60000,120,'Too many searches. Try again shortly.',{skip:req=>!req.query.q});
catalog.get('/catalog/products', catalogueSearchLimit,customerExperience,browsing,searchCatalogue);
catalog.get('/catalog/products/:id', customerExperience,browsing,getCatalogueProduct);
catalog.get('/admin/categories', allow(...STAFF), listCategories);
catalog.post('/admin/categories', allow(...STOCK), createCategory);
catalog.put('/admin/categories/:id', allow(...STOCK), updateCategory);
catalog.delete('/admin/categories/:id', allow(...STOCK), archiveCategory);
catalog.get('/admin/products', allow(...STAFF), listProducts);
catalog.get('/admin/products/item/:id', allow(...STAFF), getProduct);
catalog.get('/admin/products/scan/:code', allow(...STAFF), scanProduct);
catalog.get('/admin/products.csv', allow(...STOCK), exportProducts);
catalog.post('/admin/products/import', allow(...STOCK), importProducts);
catalog.post('/admin/products/bulk', allow(...STOCK), bulkProducts);
catalog.post('/admin/products', allow(...STOCK), createProduct);
catalog.put('/admin/products/:id', allow(...STOCK), updateProduct);
catalog.delete('/admin/products/:id', allow(...STOCK), archiveProduct);
