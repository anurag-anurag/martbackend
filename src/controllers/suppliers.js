import { Supplier } from '../models.js';
import { saveSupplier } from '../services/suppliers.js';

export const listSuppliers = async (_req,res) => res.json(await Supplier.find().sort({ name: 1 }));

export const createSupplier = saveSupplier;

export const updateSupplier = saveSupplier;
