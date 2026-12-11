import { Schema,str, req, model } from './schema.js';
import { ROLES } from '../constants/retail.js';

export const User = model("User", {
  name: str(req),
  email: str({ ...req, lowercase: true, unique: true }),
  passwordHash: str({ required() { return this.role !== 'Customer' || !this.passwordlessOnly; }, select: false }),
  passwordlessOnly: Boolean,
  loginVersion: str({ select: false }),
  role: str({ ...req, enum: ROLES, index: true }),
  active: { type: Boolean, default: true },
  permissions: { reports: Boolean, returns: Boolean },
  notifications: {type:Schema.Types.Mixed,default:undefined},
});
