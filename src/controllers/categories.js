import { Category } from '../models.js';
import { category,id,validate } from '../validation.js';
import { deactivateCategory, publicCategories, saveCategory } from '../services/categories.js';

export const listCatalogueCategories = async (_req, res) => res.json(await publicCategories());

export const listCategories = async (_req, res) => res.json(await Category.find().sort({ sort: 1, name: 1 }));

export const createCategory=async (req,res)=>{
  const row=await saveCategory(validate(category,req.body),null,req.user.id);
  req.app.get('io')?.of('/showroom').emit('catalogue:changed');
  res.status(201).json(row);
};
export const updateCategory=async (req,res)=>{
  const row=await saveCategory(validate(category,req.body),validate(id,req.params.id),req.user.id);
  req.app.get('io')?.of('/showroom').emit('catalogue:changed');
  res.json(row);
};
export const archiveCategory=async (req,res)=>{
  await deactivateCategory(validate(id,req.params.id),req.user.id);
  req.app.get('io')?.of('/showroom').emit('catalogue:changed');
  res.status(204).end();
};
