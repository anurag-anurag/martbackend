import { Router } from 'express';
import { allow, canReport, MANAGEMENT, permit, SALES } from '../auth.js';
import { getAnalytics, exportAnalytics, downloadAnalytics } from '../controllers/analytics.js';
import { getCashLedger, getAuditLog } from '../controllers/accounting.js';
import { listExpenses, recordExpense } from '../controllers/expenses.js';

export const reports = Router();

reports.get('/admin/reports', permit(canReport), getAnalytics);
reports.get('/admin/reports.csv', permit(canReport), exportAnalytics);
reports.get('/admin/reports.pdf', permit(canReport), downloadAnalytics);
reports.get('/admin/cash', allow(...SALES), getCashLedger);
reports.get('/admin/expenses', permit(canReport), listExpenses);
reports.post('/admin/expenses', allow(...MANAGEMENT), recordExpense);
reports.get('/admin/audit', permit(canReport), getAuditLog);
