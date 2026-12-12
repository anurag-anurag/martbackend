import { Router } from 'express';
import { recordMetric } from '../developer/telemetry.js';
import { z } from 'zod';
import { limit, validateBody } from '../middlewares/http.js';
import { answerSia, suggestSia } from '../services/sia-assistant.js';
import { languages, objectId } from '../services/sia-language.js';
import { classifierAvailable } from '../services/sia-provider.js';

const id = z.string().regex(objectId);
const key = z.string().max(80).refine(value => !/\p{Cc}/u.test(value));
const quantity = z.number().int().positive().max(9999999);
const budget = z.number().int().positive().max(100000000);
const context = z.object({
  category: id.optional(), search: z.string().max(100).optional(),
  selected: z.object({ id, variant: key.optional(), sellUnit: key.optional(), quantity: quantity.optional() }).strict().optional(),
  cart: z.array(z.object({ id, variant: key, sellUnit: key, quantity }).strict()).max(15).optional(),
}).strict();
const memory = z.object({
  query: z.string().max(100).optional(), category: id.optional(), colour: z.string().max(50).optional(),
  brand: z.string().max(100).optional(),
  max: budget.optional(), selected: id.optional(), results: z.array(id).max(5).optional(),
  pending: z.enum(['kit']).optional(),
}).strict();
const historyTurn = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string().trim().min(1).max(1500),
}).strict();
const prompt = z.object({
  message: z.string().trim().min(1).max(800), language: z.enum(languages).default('auto'),
  siteLanguage: z.enum(['en', 'hi']).optional(), context: context.optional(), memory: memory.optional(), product: id.optional(),
  history: z.array(historyTurn).max(8).optional(),
}).strict();

const suggestionPrompt = z.object({
  query: z.string().trim().max(160).default(''),
  product: id.optional(), exclude: z.array(id).max(5).default([]),
}).strict();

export function siaRoutes(config) {
  const router = Router();
  router.get('/sia/status', (_req, res) => res.json({ ready: true, mode: 'store', classifierAvailable: classifierAvailable(config) }));
  const reply = work => async (req, res) => {
    const controller = new AbortController();
    const disconnect = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', disconnect);
    try {
      const response = await work(req.validatedBody, { config, zone: req.app.get('zone'), user: req.user, signal: controller.signal });
      if (!controller.signal.aborted) {
        if (work === answerSia) recordMetric('sia', response.mode === 'assisted' ? 'assisted' : 'store');
        res.json(response);
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      res.off('close', disconnect);
    }
  };
  router.post('/sia/chat', limit(60000, 20, 'SIA is busy. Please try again shortly.'), validateBody(prompt), reply(answerSia));
  router.post('/sia/suggestions', limit(60000, 45, 'SIA suggestions are busy. Please try again shortly.'), validateBody(suggestionPrompt), reply(suggestSia));
  return router;
}
