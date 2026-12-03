import { z } from 'zod';
import * as v from '../validation.js';

export const customerShape = z.object({ name: v.required(), email: v.email.or(z.literal('')).optional(), phone: v.string(45).optional() }).strict();

export const creditBalance = payments => payments.reduce((sum, payment) => sum + (payment.type === 'sale' ? payment.amount : -payment.amount), 0);
