import { z } from 'zod';
import { whatsappModes } from '../../Shared/whatsapp.mjs';

const name=z.string().trim().regex(/^[a-z0-9_]{0,100}$/);
export const billingSettings=z.object({mode:z.enum(whatsappModes),pdf:z.boolean(),retry:z.boolean(),english:name,hindi:name}).strict()
  .refine(value=>value.mode!=='cloud'||!!value.english,'An approved English template name is required for automatic billing.');
export const deliveryContact=z.object({consent:z.boolean().optional(),name:z.string().trim().max(120).optional(),mobile:z.string().trim().max(30).optional()}).strict();
export const testInvoice=z.object({number:z.string().trim().max(100).min(1)}).strict();
