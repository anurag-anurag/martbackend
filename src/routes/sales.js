import { Router } from 'express';
import { allow, canReturn, permit, SALES } from '../auth.js';
import { listCustomers, addCustomer, getCustomerLedger, collectCustomerCredit } from '../controllers/customers.js';
import { createRequest, checkBag, requestStatus,listRequests,retrieve,processRequest,cancelRequest,listRequestHistory,getRequestRecord } from '../controllers/requests.js';
import { createSale, listSales, getSale, downloadInvoice } from '../controllers/sales.js';
import { customerExperience } from '../middlewares/experience.js';
import { createRefund } from '../controllers/returns.js';

export const sales = Router();

sales.get('/admin/customers', allow(...SALES), listCustomers);
sales.post('/admin/customers', allow(...SALES), addCustomer);
sales.get('/admin/customers/:id/ledger', allow(...SALES), getCustomerLedger);
sales.post('/admin/customers/:id/collect', allow(...SALES), collectCustomerCredit);
sales.post('/catalog/requests', createRequest);
sales.get('/catalog/requests/:code',customerExperience,requestStatus);
sales.post('/catalog/bag/validate',checkBag);
sales.get('/admin/requests/history',allow(...SALES),listRequestHistory);
sales.get('/admin/requests/item/:id',allow(...SALES),getRequestRecord);
sales.get('/admin/requests', allow(...SALES), listRequests);
sales.post('/admin/requests/retrieve',allow(...SALES),retrieve);
sales.post('/admin/requests/:id/process',allow(...SALES),processRequest);
sales.post('/admin/requests/:id/cancel', allow(...SALES), cancelRequest);
sales.post('/admin/sales', allow(...SALES), createSale);
sales.get('/admin/sales', allow(...SALES), listSales);
sales.get('/admin/sales/:id', allow(...SALES), getSale);
sales.get('/admin/sales/:id/invoice.pdf', allow(...SALES), downloadInvoice);
sales.post('/admin/sales/:id/refunds', permit(canReturn), createRefund);
