import { str, req, model } from './schema.js';

export const Bootstrap = model("Bootstrap", {
  key: str({ ...req, unique: true }),
});
