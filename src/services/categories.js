import { Category, Product } from '../models.js';
import { audit, transaction } from '../db.js';
import { equalId, requireThat } from '../domain.js';

let pendingCategories;

async function loadPublicCategories() {
  const categories = await Category.find({ active: true }).sort({ sort: 1, name: 1 }).lean();
  const top = new Set(categories.filter(category => !category.parent).map(category => String(category._id)));
  return categories.filter(category => !category.parent || top.has(String(category.parent)));
}

export function publicCategories() {
  if (!pendingCategories) {
    const read = loadPublicCategories().finally(() => {
      if (pendingCategories === read) pendingCategories = undefined;
    });
    pendingCategories = read;
  }
  return pendingCategories;
}

export async function saveCategory(data,key,actor) {
  const saved = await transaction(async session => {
    let row = key ? await Category.findById(key).session(session) : new Category();
    requireThat(row, 404, 'Category not found.');
    if (data.parent) {
      requireThat(!equalId(data.parent, row.id) && await Category.exists({ _id: data.parent, parent: null }).session(session), 422, 'Choose a different top-level category.');
      requireThat(!await Category.exists({ parent: row.id }).session(session), 409, 'Move child categories first.');
    }
    if (key && Object.hasOwn(data, 'parent') && !equalId(data.parent, row.parent)) {
      requireThat(!await Product.exists({ $or: [{ category: row.id }, { subcategory: row.id }] }).session(session), 409, 'Move products before changing the category level.');
    }
    row.set(data);
    row = await row.save({ session });
    await audit(actor, key ? 'update' : 'create', 'category', row.id, {}, session);
    return row;
  });
  pendingCategories = undefined;
  return saved;
}

export async function deactivateCategory(id,actor) {
  await transaction(async session=>{
    const row=await Category.findById(id).session(session);
    requireThat(row,404,'Category not found.');
    row.active=false;
    await row.save({session});
    await audit(actor,'archive','category',row.id,{},session);
  });
  pendingCategories = undefined;
}
