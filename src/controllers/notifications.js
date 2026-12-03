import { z } from 'zod';
import { id,validate } from '../validation.js';
import { feedbackOf } from '../../Shared/feedback.mjs';
import { StoreSettings } from '../models.js';
import { personalFeedback,storeFeedback } from '../validators/feedback.js';
import { listNotifications,markNotifications,setNoticePreferences } from '../services/notification-inbox.js';

export const getNotifications=async (req,res)=>res.json(await listNotifications(req.user));
export const readNotifications=async (req,res)=>{
  const body=validate(z.object({id:id.optional()}).strict(),req.body);
  await markNotifications(req.user,body.id);
  res.status(204).end();
};
export const savePreferences=async (req,res)=>{
  const body=validate(personalFeedback,req.body);
  await setNoticePreferences(req.user.id,body);
  res.json(body);
};

export const getFeedbackDefaults=async(_req,res)=>res.json(feedbackOf((await StoreSettings.findOne({key:'store'}).select('notificationDefaults').lean())?.notificationDefaults));
export const saveFeedbackDefaults=async(req,res)=>{
  const body=validate(storeFeedback,req.body);
  await StoreSettings.updateOne({key:'store'},{$set:{notificationDefaults:body}});
  req.app.get('io')?.of('/showroom').emit('experience:changed');
  res.json(body);
};
