import { str, req, model } from './schema.js';
import { ROLES } from '../constants/retail.js';

export const Role = model("Role", {
  name: str({ ...req, enum: ROLES, unique: true }),
  permissions: [String],
});
