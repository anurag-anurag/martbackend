import { str, integer, req, model } from './schema.js';

export const Counter = model('Counter', {
  key: str({ ...req, unique: true }),
  seq: integer({ default: 0 }),
});
