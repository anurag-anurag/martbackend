import { Router } from 'express';
import { z } from 'zod';
import { browsing, customerExperience } from '../middlewares/experience.js';
import { limit } from '../middlewares/http.js';
import { validate } from '../validation.js';
import { catalogueItem } from '../services/catalogue-view.js';
import { productVideos } from '../services/product-videos.js';

const idSchema = z.string().regex(/^[\da-f]{24}$/i);
const params = z.object({ variant: z.string().trim().max(80).default('') }).strict();

export function productVideoRoutes(config) {
  const router = Router();
  router.get('/catalog/products/:id/videos', limit(60000, 35, 'Too many video requests.'), customerExperience, browsing, async (req, res) => {
    const id = validate(idSchema, req.params.id);
    const { variant } = validate(params, req.query);
    if (!config.YOUTUBE_API_KEY) return res.json({ items: [] });
    const product = await catalogueItem(id, { ...req.experience, viewer3D: false }, req.app.get('zone'), req.unitPolicy);
    return res.json(await productVideos(product, variant, config));
  });
  return router;
}
