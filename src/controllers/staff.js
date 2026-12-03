import { z } from 'zod';
import { listStaff, saveStaff } from '../services/staff.js';
import { id, required, email, password, validate } from '../validation.js';

const roles = z.enum(['Admin','Cashier','Inventory Manager']);
const permissions = z.object({ reports:z.boolean(),returns:z.boolean() }).strict();
const schema = z.object({name:required(),email,password,role:roles,active:z.boolean().optional(),permissions:permissions.optional()}).strict();
const update = schema.partial().refine(value => Object.keys(value).length > 0,'Provide at least one field.');
export async function getStaff(_req,res) {
  res.json(await listStaff());
}
export async function createStaff(req,res) {
  const result = await saveStaff(req.user.id,null,validate(schema,req.body));
  res.status(201).json(result.user);
}
export async function updateStaff(req,res) {
  const result = await saveStaff(req.user.id,validate(id,req.params.id),validate(update,req.body));
  if (result.revoke) req.app.get('io')?.in('user:' + result.user._id).disconnectSockets(true);
  res.status(204).end();
}
