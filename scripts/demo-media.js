import mongoose from 'mongoose';
import { getConfig } from '../src/config.js';
import { connect } from '../src/db.js';
import { Product } from '../src/models.js';

const config=getConfig();
const uri=new URL(config.MONGODB_URI);
if (config.NODE_ENV!=='development' || !['127.0.0.1','localhost'].includes(uri.hostname) || !uri.pathname.endsWith('_demo')) {
  throw new Error('Demo media requires a loopback development database ending in _demo.');
}
try {
  await connect(config);
  let updated=0;
  for (const [sku,asset] of [['DEMO-003','ring'],['DEMO-009','bucket'],['DEMO-010','bottle'],['DEMO-011','container'],['DEMO-017','grocery']]) {
    const result=await Product.updateOne({sku,demo:true,modelPath:{$exists:false}},{$set:{modelPath:'/media/models/'+asset+'.glb',modelIllustrative:true}});
    updated+=result.modifiedCount;
  }
  console.log('Linked original illustrative models to '+updated+' demo products.');
} finally {
  await mongoose.disconnect();
}
