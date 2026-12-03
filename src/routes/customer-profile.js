import { Router } from 'express';
import { allow } from '../auth.js';
import { getAccount,getRequestContact,getProfile,putAccount,putProfile } from '../controllers/customer-profile.js';

export const customerRoutes = Router();
customerRoutes.get('/customer/profile',allow('Customer'),getProfile);
customerRoutes.put('/customer/profile',allow('Customer'),putProfile);
customerRoutes.get('/customer/account',allow('Customer'),getAccount);
customerRoutes.put('/customer/account',allow('Customer'),putAccount);

customerRoutes.get('/customer/request-contact',allow('Customer'),getRequestContact);
