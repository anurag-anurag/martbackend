import { Router } from 'express';
import { allow,STOCK } from '../auth.js';
import { limit } from '../middlewares/http.js';
import { listJobs,queueJob,cancelJob,retryJob,reviewJob,previewJob } from '../controllers/generation.js';

export const generationRoutes=Router();
const guard=allow(...STOCK);
const queueLimit=limit(60000,20,'Too many generation requests. Try again shortly.');
generationRoutes.get('/admin/3d-jobs',guard,listJobs);
generationRoutes.post('/admin/3d-jobs',guard,queueLimit,queueJob);
generationRoutes.post('/admin/3d-jobs/:id/cancel',guard,cancelJob);
generationRoutes.post('/admin/3d-jobs/:id/retry',guard,queueLimit,retryJob);
generationRoutes.get('/admin/3d-jobs/:id/preview',guard,previewJob);
generationRoutes.post('/admin/3d-jobs/:id/:action',allow('Owner'),reviewJob);
