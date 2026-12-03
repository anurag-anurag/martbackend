import { Router } from 'express';
import { allow,STAFF } from '../auth.js';
import { getNotifications,readNotifications,savePreferences,getFeedbackDefaults,saveFeedbackDefaults } from '../controllers/notifications.js';

export const notificationsRoutes=Router();
notificationsRoutes.get('/admin/notifications',allow(...STAFF),getNotifications);
notificationsRoutes.post('/admin/notifications/read',allow(...STAFF),readNotifications);
notificationsRoutes.put('/admin/notifications/preferences',allow(...STAFF),savePreferences);

notificationsRoutes.get('/admin/notification-defaults',allow(...STAFF),getFeedbackDefaults);
notificationsRoutes.put('/admin/notification-defaults',allow('Owner'),saveFeedbackDefaults);
