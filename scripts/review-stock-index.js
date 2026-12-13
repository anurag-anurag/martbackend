import { isDeepStrictEqual } from 'node:util';
import mongoose from 'mongoose';

const flags=process.argv.slice(2);
const apply=flags.includes('--apply');
const dryRun=flags.includes('--dry-run');
const expectedDatabase=flags.find(flag=>flag.startsWith('--database='))?.slice('--database='.length);
const productId=flags.find(flag=>flag.startsWith('--product='))?.slice('--product='.length);
if ((apply && dryRun) || !expectedDatabase || !process.env.SURYA_INDEX_URI ||
    flags.some(flag=>!['--dry-run','--apply'].includes(flag) && !/^--(?:database|product)=/.test(flag))) {
  throw new Error('Set SURYA_INDEX_URI and pass --database=NAME with --dry-run or --apply. An optional --product=ID selects the stock plan sample.');
}
if (productId && !/^[a-f\d]{24}$/i.test(productId)) throw new Error('The plan sample must be a product ObjectId.');

const name='perf_sellable_product_expiry';
const key={product:1,expiresAt:1};
const partialFilterExpression={quantity:{$gt:0}};
const client=new mongoose.mongo.MongoClient(process.env.SURYA_INDEX_URI,{
  serverSelectionTimeoutMS:5000,appName:'surya-stock-index-review',
});

function planStage(entry) {
  return {
    indexNames:entry.indexesUsed??[],
    documentsExamined:Number(entry.totalDocsExamined??0),
    keysExamined:Number(entry.totalKeysExamined??0),
  };
}

try {
  const database=client.db();
  if (database.databaseName!==expectedDatabase) throw new Error('The URI must name the explicitly selected database.');
  await client.connect();
  const batches=database.collection('inventorybatches');
  const products=database.collection('products');
  const indexes=await batches.indexes();
  const existing=indexes.find(index=>index.name===name);
  const equivalent=indexes.find(index=>isDeepStrictEqual(index.key,key) &&
    isDeepStrictEqual(index.partialFilterExpression,partialFilterExpression) &&
    !index.hidden && !index.unique && !index.collation);
  if (existing && equivalent?.name!==name) throw new Error('The proposed index name exists with different options.');
  const sample=productId?new mongoose.Types.ObjectId(productId):
    (await products.findOne({status:'active'},{projection:{_id:1},maxTimeMS:3000}))?._id;
  const pipeline=sample && [
    {$match:{_id:sample}},
    {$lookup:{
      from:'inventorybatches',localField:'_id',foreignField:'product',as:'stockMatch',
      pipeline:[{$match:{quantity:{$gt:0},$or:[{expiresAt:{$gt:new Date()}},{expiresAt:null}]}},{$limit:1},{$project:{_id:1}}],
    }},
  ];
  const explain=async ()=>{
    if (!pipeline) return null;
    const result=await products.aggregate(pipeline,{maxTimeMS:5000}).explain('executionStats');
    const lookup=result.stages?.find(stage=>stage.$lookup);
    return lookup?planStage(lookup):null;
  };
  const before=await explain();
  if (apply && !equivalent) await batches.createIndex(key,{name,partialFilterExpression});
  console.log(JSON.stringify({
    mode:apply?'apply':'dry-run',
    inventoryBatchIndexes:indexes.map(index=>({name:index.name,key:index.key,partialFilterExpression:index.partialFilterExpression})),
    proposal:{name,key,partialFilterExpression},
    existingEquivalent:equivalent?.name??null,
    samplePlanBefore:before,
    ...(apply&&{samplePlanAfter:await explain(),created:!equivalent}),
  },null,2));
} finally {
  await client.close();
}
