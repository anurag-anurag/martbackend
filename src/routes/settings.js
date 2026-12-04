import { Router } from 'express';
import { allow,MANAGEMENT } from '../auth.js';
import { limit,validateBody } from '../middlewares/http.js';
import { getBranding,putBranding } from '../controllers/branding.js';
import { brandingSchema } from '../validators/branding.js';
import { settings } from '../validation.js';
import { getAccessCodes,getPublicSettings,getStoreSettings,putStoreSettings } from '../controllers/settings.js';

export const settingsRoutes=Router();
settingsRoutes.get('/settings',getPublicSettings);
settingsRoutes.get('/admin/settings',allow(...MANAGEMENT),getStoreSettings);
settingsRoutes.put('/admin/settings',allow(...MANAGEMENT),validateBody(settings),putStoreSettings);
settingsRoutes.post('/admin/settings/access-qr',allow(...MANAGEMENT),limit(60000,20,'Too many QR requests. Try again shortly.'),getAccessCodes);

settingsRoutes.get('/admin/store-branding',allow('Owner'),getBranding);
settingsRoutes.put('/admin/store-branding',allow('Owner'),validateBody(brandingSchema),putBranding);
