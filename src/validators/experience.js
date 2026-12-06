import { z } from 'zod';
import { id } from './retail.js';
const accessFields={requireCustomerName:z.boolean().optional(),allowContinueGuest:z.boolean().optional(),loginAnimations:z.boolean().optional()};

export const experienceSchema=z.object({
  mode:z.enum(['showroom','shopping']),qrCheckout:z.boolean(),registration:z.boolean(),guestBrowsing:z.boolean(),
  prices:z.boolean(),recentlyViewed:z.boolean(),favourites:z.boolean(),voiceAssistant:z.boolean(),voiceSearch:z.boolean(),
  viewer3D:z.boolean(),autoGenerate3D:z.boolean(),slideshow:z.boolean(),animations:z.boolean(),promotions:z.boolean(),offers:z.boolean().optional(),heroProduct:id.or(z.literal('')).optional(),
  stockDisplay:z.enum(['show','last','hide']),fullscreen:z.boolean(),theme:z.enum(['system','light','dark']),
  language:z.enum(['en','hi']),slideshowMs:z.number().int().min(1500).max(6000),
  animationIntensity:z.number().int().min(0).max(100),cardSize:z.enum(['compact','large','gallery']),
  columns:z.number().int().min(2).max(3),inactivityMinutes:z.number().int().min(0).max(30),
  guestShopping:z.boolean().optional(),shoppingBag:z.boolean().optional(),loginReminder:z.boolean().optional(),loginReminderSeconds:z.number().int().min(1).max(120).optional(),requireGuestMobile:z.boolean().optional(),
  ...accessFields,productNarration:z.boolean().optional(),voiceSpeed:z.number().min(.6).max(1.6).optional(),voiceVolume:z.number().int().min(0).max(100).optional(),
  requestExpirationMinutes:z.number().int().min(5).max(720),
}).strict().partial().refine(value=>Object.keys(value).length>0,'Choose at least one setting.');

export const shoppingControlsSchema=z.object({shoppingEnabled:z.boolean(),qrCheckout:z.boolean(),guestShopping:z.boolean(),shoppingBag:z.boolean(),
  loginReminder:z.boolean(),loginReminderSeconds:z.number().int().min(1).max(120),requireGuestMobile:z.boolean(),
  ...accessFields,registration:z.boolean().optional(),guestBrowsing:z.boolean().optional(),
}).strict().partial().refine(value=>Object.keys(value).length>0,'Choose at least one setting.');
