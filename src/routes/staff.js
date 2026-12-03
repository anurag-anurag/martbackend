import { Router } from 'express';
import { allow } from '../auth.js';
import { createStaff, getStaff, updateStaff } from '../controllers/staff.js';

export const staffRoutes = Router();
staffRoutes.get('/admin/users',allow('Owner'),getStaff);
staffRoutes.post('/admin/users',allow('Owner'),createStaff);
staffRoutes.put('/admin/users/:id',allow('Owner'),updateStaff);
