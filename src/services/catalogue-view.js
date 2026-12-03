import { GenerationJob } from '../models/generation-job.js';
import { priceLine,retailDay } from '../../Shared/pricing.mjs';
import { createCatalogueRanker,normalizeSearch } from '../../Shared/catalogue-search.mjs';
import mongoose from 'mongoose';
import { Product,InventoryBatch } from '../models.js';
import { requireThat,sellableFilter } from '../domain.js';
import { publicCategories } from './categories.js';
import { activeProductFields,sorts } from './products.js';

const fields=Object.fromEntries(activeProductFields.split(' ').map(key=>[key,1]));
function availabilityStages() {
  return [
    {$lookup:{from:InventoryBatch.collection.name,localField:'_id',foreignField:'product',
      pipeline:[{$match:{quantity:{$gt:0},...sellableFilter()}},{$group:{_id:'$variant',units:{$sum:'$quantity'}}}],as:'counts'}},
    {$set:{available:{$sum:'$counts.units'}}},
    {$set:{out:{$cond:[{$gt:['$available',0]},0,1]}}},
  ];
}
function exposed(product,policy,day,processing) {
  const {counts,...row}=product;
  delete row.out;
  delete row.effective;
  delete row.offerPercent;
  if(policy.viewer3D)row.modelProcessing=processing.has(String(row._id));
  row.stock=Object.fromEntries(counts.map(value=>[value._id || 'base',value.units]));
  if (!policy.prices) {
    for(const key of ['price','mrp','discount','tax','offerTitle','offerStart','offerEnd'])delete row[key];
    row.variants=row.variants?.map(({price:_price,...variant})=>variant) || [];
  }
  else {
    row.pricing=priceLine(row,'',1000,0,0,day);
    row.pricingDay=day;
    if(!row.pricing?.savings){
      delete row.offerStart;delete row.offerEnd;delete row.offerTitle;
      if(row.pricingMode==='selling'){row.price=row.pricing.sellingPrice;row.discount=0;}
    }
  }
  return row;
}
async function processingModels(rows,policy) {
  if(!policy.viewer3D||!rows.length)return new Set();
  const active=await GenerationJob.distinct('product',{product:{$in:rows.map(row=>row._id)},status:{$in:['queued','processing','generated','awaiting-approval']}});
  return new Set(active.map(String));
}
function categoryFilter(data,categories) {
  const top=categories.filter(row=>!row.parent);
  const children=categories.filter(row=>row.parent);
  const ids=rows=>rows.map(row=>row._id);
  return { status:'active',
    category:{$in:ids(data.category?top.filter(row=>String(row._id)===data.category):top)},
    ...(data.subcategory
      ? {subcategory:{$in:ids(children.filter(row=>String(row._id)===data.subcategory))}}
      : {$or:[{subcategory:null},{subcategory:{$in:ids(children)}}]}),
  };
}
function stockFilter(policy,availability) {
  if(availability==='in' || policy.stockDisplay==='hide') {
    return {available:availability==='out' ? {$lt:0} : {$gt:0}};
  }
  return availability==='out'?{available:0}:{};
}
const searchFields=Object.fromEntries('name nameHi brand sku scanCodes barcode tags searchKeywords category subcategory description out'.split(' ').map(field=>[field,1]));
async function rankedPage({base,stock,sort,categories,data,policy,signal}) {
  const rank=createCatalogueRanker(data.q,categories);
  const skip=(data.page-1)*data.limit;
  const buckets=Array.from({length:14},()=>({total:0,rows:[]}));
  const needsStock=policy.stockDisplay!=='show'||data.availability!=='all';
  // Filter visibility, prices and the requested stock policy before scoring. Stream only fields used by search.
  const cursor=Product.aggregate([...base,...(needsStock?stock:[]),{$sort:sort},{$project:searchFields}])
    .option({maxTimeMS:7000}).cursor({batchSize:128});
  const deadline=Date.now()+8500;
  try {
    for await (const row of cursor){
      signal?.throwIfAborted();
      requireThat(Date.now()<=deadline,503,'Search is temporarily busy. Try again or browse by category.');
      const score=rank(row);
      if(!Number.isFinite(score))continue;
      const bucket=buckets[score+(policy.stockDisplay==='last'&&row.out?7:0)];
      bucket.total++;
      if(bucket.rows.length<skip+data.limit)bucket.rows.push({_id:row._id,score});
    }
  } catch(error) {
    if(error.code===50)requireThat(false,503,'Search is temporarily busy. Try again or browse by category.');
    throw error;
  } finally {await cursor.close();}
  const total=buckets.reduce((sum,bucket)=>sum+bucket.total,0);
  const selection=buckets.flatMap(bucket=>bucket.rows).slice(skip,skip+data.limit);
  if(!selection.length)return {items:[],total};
  const ids=selection.map(row=>row._id);
  const documents=await Product.aggregate([{$match:{_id:{$in:ids}}},...base,...stock]).option({maxTimeMS:3500});
  const byId=new Map(documents.map(row=>[String(row._id),row]));
  const items=ids.map(id=>byId.get(String(id))).filter(Boolean);
  return {items,total,suggestion:data.page===1&&selection[0].score===4?items[0]?.name:undefined};
}
export async function catalogue(data,policy,zone,signal) {
  const day=retailDay(new Date(),zone);
  requireThat(policy.prices || (data.min===undefined && data.max===undefined && !data.sort.startsWith('price-') && data.sort!=='discount-desc' && data.mode!=='offers'),400,'Prices are hidden in the showroom.');
  const categories=await publicCategories();
  const filter=categoryFilter(data,categories);
  if(data.photos==='only')filter.images={$regex:/^\/uploads\/.+\.(?:jpg|jpeg|png|webp)$/i};
  if(data.mode==='featured')filter.featured=true;
  if(data.mode==='offers'&&policy.offers===false)return {items:[],total:0,page:data.page};
  if(data.mode==='new')filter.createdAt={$gte:new Date(Date.now()-30*86400000)};
  if(data.mode==='trending')filter.sold={$gt:0};
  const key=data.sort==='featured' && data.mode==='trending'?'trending':data.sort;
  const order=key==='price-asc'?{effective:1}:key==='price-desc'?{effective:-1}:key==='discount-desc'?{offerPercent:-1}:sorts[key];
  const sort={...(policy.stockDisplay==='last'&&{out:1}),...order,_id:1};
  const mrp={$ifNull:['$mrp',0]};
  const within={$and:[
    {$or:[{$eq:[{$ifNull:['$offerStart','']},'']},{$lte:['$offerStart',day]}]},
    {$or:[{$eq:[{$ifNull:['$offerEnd','']},'']},{$gte:['$offerEnd',day]}]},
  ]};
  const effective={$cond:[{$eq:['$pricingMode','selling']},{$cond:[{$or:[within,{$lte:[mrp,0]}]},'$price',mrp]},
    {$subtract:['$price',{$floor:{$add:[.5,{$divide:[{$multiply:['$price',{$ifNull:['$discount',0]}]},10000]}]}}]}]};
  const priceFilter={...(data.min!==undefined&&{$gte:data.min}),...(data.max!==undefined&&{$lte:data.max})};
  const priceStages=[{$set:{effective}},{$set:{offerPercent:{$cond:[{$gt:[mrp,'$effective']},{$divide:[{$subtract:[mrp,'$effective']},mrp]},0]}}}];
  if(Object.keys(priceFilter).length)priceStages.push({$match:{effective:priceFilter}});
  if(data.mode==='offers')priceStages.push({$match:{offerPercent:{$gt:0}}});
  const base=[{$match:filter},{$project:fields},...priceStages];
  const stock=[...availabilityStages(),{$match:stockFilter(policy,data.availability)}];
  const skip=(data.page-1)*data.limit;
  if(normalizeSearch(data.q)){
    const {items,total,suggestion}=await rankedPage({base,stock,sort,categories,data,policy,signal});
    const processing=await processingModels(items,policy);
    return {items:items.map(row=>exposed(row,policy,day,processing)),total,page:data.page,...(suggestion&&{suggestion})};
  }
  const [page]=await Product.aggregate([
    ...base,...stock,
    {$facet:{items:[{$sort:sort},{$skip:skip},{$limit:data.limit}],total:[{$count:'count'}]}},
  ]);
  const items=page.items,total=page.total[0]?.count||0;
  const processing=await processingModels(items,policy);
  return {items:items.map(row=>exposed(row,policy,day,processing)),total,page:data.page};
}
export async function catalogueItem(id,policy,zone) {
  const day=retailDay(new Date(),zone);
  const filter=categoryFilter({},await publicCategories());
  const [row]=await Product.aggregate([{$match:{...filter,_id:new mongoose.Types.ObjectId(id)}},{$project:fields},...availabilityStages(),{$match:stockFilter(policy,'all')}]);
  requireThat(row,404,'Product not found.');
  return exposed(row,policy,day,await processingModels([row],policy));
}
