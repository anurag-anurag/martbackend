import { Supplier } from '../models.js';
import { audit, transaction } from '../db.js';
import * as v from '../validation.js';
import { document } from '../utils/record.js';

export async function saveSupplier(req,res) {
  const data = v.validate(v.supplier, req.body);
  const id = req.params.id && v.validate(v.id, req.params.id);
  const result = await transaction(async session => {
    const supplier = id ? await document(Supplier, id, session, 'Supplier') : new Supplier();
    supplier.set(data);
    await supplier.save({ session });
    await audit(req.user.id, id ? 'update' : 'create', 'supplier', supplier.id, {}, session);
    return supplier;
  });
  res.status(id ? 200 : 201).json(result);
}
