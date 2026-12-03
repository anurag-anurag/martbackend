import express,{ Router } from 'express';
import { allow,MANAGEMENT,SALES } from '../auth.js';
import { acceptWebhook,connectionTest,getBillingAvailability,getBillingSettings,saveBillingSettings,sendInvoice,sendTestInvoice,verifyWebhook } from '../controllers/whatsapp.js';
import { limit,validateBody } from '../middlewares/http.js';
import { billingSettings,deliveryContact,testInvoice } from '../validators/whatsapp.js';

export function registerWhatsappWebhook(app) {
  const path='/api/v1/webhooks/whatsapp';
  app.get(path,limit(60000,60,'Too many verification requests.'),verifyWebhook);
  app.post(path,limit(60000,600,'Webhook rate limit reached.'),express.raw({type:'application/json',limit:'512kb'}),acceptWebhook);
}
export function whatsappRoutes() {
  const routes=Router();
  const manage=allow(...MANAGEMENT);
  const sendLimit=limit(60000,12,'Please wait before trying WhatsApp again.');
  routes.get('/admin/whatsapp-billing',manage,getBillingSettings);
  routes.get('/admin/whatsapp-billing/availability',allow(...SALES),getBillingAvailability);
  routes.put('/admin/whatsapp-billing',manage,validateBody(billingSettings),saveBillingSettings);
  routes.post('/admin/whatsapp-billing/test-connection',manage,sendLimit,connectionTest);
  routes.post('/admin/whatsapp-billing/test-invoice',manage,sendLimit,validateBody(testInvoice),sendTestInvoice);
  routes.post('/admin/sales/:id/whatsapp',allow(...SALES),sendLimit,validateBody(deliveryContact),sendInvoice);
  return routes;
}
