import { setServers } from 'node:dns';
import mongoose from 'mongoose';
import { initializeDeveloperModels } from '../developer/models.js';
import { productAiModels } from '../services/product-ai-storage.js';
import { allModels, AuditLog, Role, ROLES, StoreSettings } from '../models.js';
import { STAFF, SALES, STOCK, MANAGEMENT } from '../auth.js';
import { ensureSkuCounter } from '../services/sku.js';

export async function connect(config, { initialize = true } = {}) {
  if (config.MONGODB_URI.startsWith('mongodb+srv:') && config.MONGODB_DNS_SERVERS?.length) {
    setServers(config.MONGODB_DNS_SERVERS);
  }
  await mongoose.connect(config.MONGODB_URI, {
    serverSelectionTimeoutMS: initialize ? 12000 : 20000,
    autoIndex: initialize,
    autoCreate: initialize,
    ...(config.MONGODB_URI.startsWith('mongodb+srv:') && { family: 4 }),
    ...(!initialize && { maxPoolSize: 5 }),
  });
  const topology = await mongoose.connection.db.admin().command({ hello: 1 });
  if (!topology.setName && topology.msg !== 'isdbgrid') {
    await mongoose.disconnect();
    throw new Error('MongoDB needs a replica set or a sharded cluster for retail transactions.');
  }
  if (!initialize) {
    const store = await StoreSettings.exists({ key: 'store' });
    if (!store) throw new Error('The configured development database has no store settings.');
    return;
  }
  await Promise.all([...allModels,...productAiModels].map(async model => {
    try {
      await model.init();
    } catch (error) {
      console.error(JSON.stringify({
        operation: 'initialize MongoDB collection and indexes',
        model: model.modelName,
        ...(Number.isSafeInteger(error?.code) && { code: error.code }),
      }));
      throw error;
    }
  }));
  if (config.DEVELOPER_ENABLED === 'true' && config.DEVELOPER_ENCRYPTION_KEY) await initializeDeveloperModels();
  await StoreSettings.updateOne({ key: 'store' }, { $setOnInsert: { key: 'store' } }, { upsert: true });
  await Promise.all(ROLES.map(name => Role.updateOne({ name }, { $set: { permissions: [
    ...(STAFF.includes(name) ? ['staff'] : ['kiosk']),
    ...(SALES.includes(name) ? ['sales'] : []),
    ...(STOCK.includes(name) ? ['stock'] : []),
    ...(MANAGEMENT.includes(name) ? ['management'] : []),
    ...(name === 'Owner' ? ['owner'] : []),
  ] } }, { upsert: true })));
  await ensureSkuCounter();
}
export async function databaseReady() {
  if(mongoose.connection.readyState!==1)return false;
  try{return (await mongoose.connection.db.command({ping:1},{timeoutMS:1500})).ok===1;}
  catch{return false;}
}
export const transaction = callback => mongoose.connection.transaction(callback);
export async function audit(actor, action, entity, target, details, session) {
  await AuditLog.create([{ actor, action, entity, target: String(target || ''), details }], { session });
}
