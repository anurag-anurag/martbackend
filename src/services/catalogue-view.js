import { GenerationJob } from '../models/generation-job.js';
import { applyBatchMrpToProduct, priceLine,retailDay } from '../../Shared/pricing.mjs';
import { createCatalogueRanker,normalizeSearch } from '../../Shared/catalogue-search.mjs';
import mongoose from 'mongoose';
import { Product,InventoryBatch } from '../models.js';
import { requireThat,sellableFilter } from '../domain.js';
import { publicCategories } from './categories.js';
import { activeProductFields,sorts } from './products.js';
import { storeSettings, unitPolicyOf } from './settings.js';

const fields=Object.fromEntries(activeProductFields.split(' ').map(key=>[key,1]));
const sellableStock=()=>({quantity:{$gt:0},...sellableFilter()});
function batchLookup() {
  return {from:InventoryBatch.collection.name,localField:'_id',foreignField:'product',
    pipeline:[{$match:sellableStock()}]};
}
function stockProbeStages(lookup) {
  return [
    {$lookup:{...lookup,pipeline:[...lookup.pipeline,{$limit:1},{$project:{_id:1}}],as:'stockMatch'}},
    {$set:{out:{$cond:[{$gt:[{$size:'$stockMatch'},0]},0,1]}}},
    {$unset:'stockMatch'},
  ];
}
function batchDetails(lookup) {
  return {$lookup:{...lookup,pipeline:[...lookup.pipeline,{$project:{variant:1,quantity:1,packs:1,mrp:1,price:1,expiresAt:1,createdAt:1}}],as:'batches'}};
}
function exposed(product,policy,unitPolicy,day,processing) {
  const {batches,...rawRow}=product;
  const row=applyBatchMrpToProduct(rawRow,batches||[]);
  delete row.out;
  delete row.effective;
  delete row.offerPercent;
  if(policy.viewer3D)row.modelProcessing=processing.has(String(row._id));
  const stock=Object.create(null);
  const packStock=Object.create(null);
  const convs=new Map((row.sellingUnits||[]).map(u=>[u.key,u.conversion]));
  for(const batch of batches||[]) {
    const vk=batch.variant||'base';
    stock[vk]=(stock[vk]||0)+batch.quantity;
    const entry=packStock[vk]||{loose:0,packs:Object.create(null)};
    let sealed=0;
    for(const pack of batch.packs||[]) {
      const conv=convs.get(pack.unitKey)||0;
      if(conv>0&&pack.count>0){sealed+=pack.count*conv;entry.packs[pack.unitKey]=(entry.packs[pack.unitKey]||0)+pack.count;}
    }
    entry.loose+=Math.max(0,batch.quantity-sealed);
    packStock[vk]=entry;
  }
  row.stock=stock;
  row.packStock=packStock;
  const archivedKeys=new Set((row.variants||[]).filter(v=>v.archived||v.active===false).map(v=>v.key));
  row.available=Object.entries(stock).filter(([vk])=>!archivedKeys.has(vk)).reduce((sum,[,q])=>sum+q,0);
  row.variants=(row.variants||[]).filter(v=>!v.archived&&v.active!==false);
  if (!policy.prices) {
    for(const key of ['price','mrp','previousMrp','mrpUpdatedAt','mrpUpdate','mrpUpdateByVariant','batchTiers','discount','tax','offerTitle','offerStart','offerEnd'])delete row[key];
    row.variants=row.variants?.map(({price:_price,mrp:_mrp,...variant})=>variant) || [];
    row.sellingUnits=row.sellingUnits?.map(({key,name,nameHi,conversion,barcode,autoConvert,active})=>({key,name,nameHi,conversion,barcode,autoConvert,active})) || [];
    row.quantityRules=[];
  }
  else {
    row.pricing=priceLine(row,'',1000,0,0,day,{policy:unitPolicy});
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
  if(availability==='in')return {out:0};
  if(policy.stockDisplay==='hide')return {out:availability==='out'?-1:0};
  return availability==='out'?{out:1}:{};
}
const searchFields=Object.fromEntries('name nameHi brand sku scanCodes barcode tags searchKeywords category subcategory description'.split(' ').map(field=>[field,1]));
async function stockedProductIds(rows,batchMatch,options={}) {
  const groups=await InventoryBatch.aggregate([
    {$match:{...batchMatch,product:{$in:rows.map(row=>row._id)}}},
    {$group:{_id:'$product'}},
  ]).option(options);
  return new Set(groups.map(row=>String(row._id)));
}

export async function pageWithAvailability(base,sort,{out,page,limit,batchMatch=sellableStock(),signal}) {
  const batchSize=256;
  const cursor=Product.aggregate([...base,{$sort:sort},{$project:{_id:1}}]).cursor({batchSize});
  const skip=(page-1)*limit;
  const ids=[], batch=[];
  let total=0;
  async function collect() {
    if(!batch.length)return;
    signal?.throwIfAborted();
    const stocked=await stockedProductIds(batch,batchMatch);
    for(const row of batch) {
      if(stocked.has(String(row._id))!==(out===0))continue;
      if(total>=skip&&ids.length<limit)ids.push(row._id);
      total++;
    }
    batch.length=0;
  }
  try {
    for await (const row of cursor) {
      signal?.throwIfAborted();
      batch.push(row);
      if(batch.length===batchSize)await collect();
    }
    await collect();
  } finally {await cursor.close();}
  return {ids,total};
}

async function productsInOrder(ids,pipeline,options={}) {
  if(!ids.length)return [];
  const documents=await Product.aggregate([{$match:{_id:{$in:ids}}},...pipeline]).option(options);
  const byId=new Map(documents.map(row=>[String(row._id),row]));
  return ids.map(id=>byId.get(String(id))).filter(Boolean);
}

async function rankedPage({base,lookup,details,sort,categories,data,policy,stockMatch,signal}) {
  const rank=createCatalogueRanker(data.q,categories);
  const skip=(data.page-1)*data.limit;
  const buckets=Array.from({length:14},()=>({total:0,rows:[]}));
  const needsStock=policy.stockDisplay==='last'||stockMatch.out!==undefined;
  // Relevance is independent of stock. Only look up batches for products that match the query.
  const cursor=Product.aggregate([...base,{$sort:sort},{$project:searchFields}])
    .option({maxTimeMS:7000}).cursor({batchSize:128});
  const deadline=Date.now()+8500;
  const matches=[];
  function collect(row,score,out) {
    if(stockMatch.out!==undefined&&stockMatch.out!==out)return;
    const bucket=buckets[score+(policy.stockDisplay==='last'&&out?7:0)];
    bucket.total++;
    if(bucket.rows.length<skip+data.limit)bucket.rows.push({_id:row._id,score});
  }
  async function collectWithStock() {
    if(!matches.length)return;
    signal?.throwIfAborted();
    requireThat(Date.now()<deadline,503,'Search is temporarily busy. Try again or browse by category.');
    const stocked=await stockedProductIds(matches,lookup.pipeline[0].$match,{maxTimeMS:Math.max(1,deadline-Date.now())});
    for(const row of matches)collect(row,row.score,stocked.has(String(row._id))?0:1);
    matches.length=0;
  }
  try {
    for await (const row of cursor){
      signal?.throwIfAborted();
      requireThat(Date.now()<=deadline,503,'Search is temporarily busy. Try again or browse by category.');
      const score=rank(row);
      if(!Number.isFinite(score))continue;
      if(!needsStock)collect(row,score,0);
      else {
        matches.push({_id:row._id,score});
        if(matches.length===128)await collectWithStock();
      }
    }
    await collectWithStock();
  } catch(error) {
    if(error.code===50)requireThat(false,503,'Search is temporarily busy. Try again or browse by category.');
    throw error;
  } finally {await cursor.close();}
  const total=buckets.reduce((sum,bucket)=>sum+bucket.total,0);
  const selection=buckets.flatMap(bucket=>bucket.rows).slice(skip,skip+data.limit);
  if(!selection.length)return {items:[],total};
  const ids=selection.map(row=>row._id);
  const items=await productsInOrder(ids,[...base,details,
    ...(stockMatch.out!==undefined?[{$match:{'batches.0':{$exists:stockMatch.out===0}}}]:[]),
  ],{maxTimeMS:3500});
  return {items,total,suggestion:data.page===1&&selection[0].score===4?items[0]?.name:undefined};
}
export async function catalogue(data,policy,zone,signal,unitPolicy) {
  const day=retailDay(new Date(),zone);
  requireThat(policy.prices || (data.min===undefined && data.max===undefined && !data.sort.startsWith('price-') && data.sort!=='discount-desc' && data.mode!=='offers'),400,'Prices are hidden in the showroom.');
  const categories=await publicCategories();
  const filter=categoryFilter(data,categories);
  if(data.withShades===true) filter.variants={$elemMatch:{color:/^#[a-f\d]{6}$/i}};
  if(data.photos==='only')filter.images={$regex:/^\/uploads\/.+\.(?:jpg|jpeg|png|webp)$/i};
  if(data.mode==='featured')filter.featured=true;
  if(data.mode==='offers'&&policy.offers===false)return {items:[],total:0,page:data.page};
  if(data.mode==='new')filter.newArrival=true;
  if(data.mode==='trending')filter.sold={$gt:0};
  const key=data.sort==='featured' && data.mode==='trending'?'trending':data.sort;
  const order=key==='price-asc'?{effective:1}:key==='price-desc'?{effective:-1}:key==='discount-desc'?{offerPercent:-1}:sorts[key];
  const productSort={...order,_id:1};
  const sort={...(policy.stockDisplay==='last'&&{out:1}),...productSort};
  const mrp={$ifNull:['$mrp',0]};
  const within={$and:[
    {$or:[{$eq:[{$ifNull:['$offerStart','']},'']},{$lte:['$offerStart',day]}]},
    {$or:[{$eq:[{$ifNull:['$offerEnd','']},'']},{$gte:['$offerEnd',day]}]},
  ]};
  const effective={$cond:[{$eq:['$pricingMode','selling']},{$cond:[{$or:[within,{$lte:[mrp,0]}]},'$price',mrp]},
    {$subtract:['$price',{$floor:{$add:[.5,{$divide:[{$multiply:['$price',{$ifNull:['$discount',0]}]},10000]}]}}]}]};
  const priceFilter={...(data.min!==undefined&&{$gte:data.min}),...(data.max!==undefined&&{$lte:data.max})};
  const needsPrice=key.startsWith('price-')||key==='discount-desc'||data.mode==='offers'||Object.keys(priceFilter).length;
  const priceStages=needsPrice?[{$set:{effective}}]:[];
  if(Object.keys(priceFilter).length)priceStages.push({$match:{effective:priceFilter}});
  if(key==='discount-desc'||data.mode==='offers')priceStages.push({$set:{
    offerPercent:{$cond:[{$gt:[mrp,'$effective']},{$divide:[{$subtract:[mrp,'$effective']},mrp]},0]},
  }});
  if(data.mode==='offers')priceStages.push({$match:{
    $and:[
      {$or:[
        {inOffer:true},
        {offerTitle:{$nin:[null,'']}},
        {offerStart:{$nin:[null,'']}},
        {offerEnd:{$nin:[null,'']}},
        {$and:[{quantityOffersEnabled:true},{'quantityRules.0':{$exists:true}}]},
      ]},
      {$or:[
        {offerPercent:{$gt:0}},
        {$and:[{quantityOffersEnabled:true},{'quantityRules.0':{$exists:true}}]},
      ]},
    ],
  }});
  const base=[{$match:filter},{$project:fields},...priceStages];
  const lookup=batchLookup();
  const stockMatch=stockFilter(policy,data.availability);
  const details=batchDetails(lookup);
  const skip=(data.page-1)*data.limit;
  unitPolicy??=unitPolicyOf(await storeSettings());
  if(normalizeSearch(data.q)){
    const {items,total,suggestion}=await rankedPage({base,lookup,details,sort:productSort,categories,data,policy,stockMatch,signal});
    const processing=await processingModels(items,policy);
    return {items:items.map(row=>exposed(row,policy,unitPolicy,day,processing)),total,page:data.page,...(suggestion&&{suggestion})};
  }
  if(stockMatch.out!==undefined) {
    if(stockMatch.out<0)return {items:[],total:0,page:data.page};
    const {ids,total}=await pageWithAvailability(base,productSort,{
      out:stockMatch.out,page:data.page,limit:data.limit,batchMatch:lookup.pipeline[0].$match,signal,
    });
    const items=await productsInOrder(ids,[...base,details,{$match:{'batches.0':{$exists:stockMatch.out===0}}}]);
    const processing=await processingModels(items,policy);
    return {items:items.map(row=>exposed(row,policy,unitPolicy,day,processing)),total,page:data.page};
  }
  const fillStockFirst=data.page===1&&policy.stockDisplay==='last'&&data.availability==='all';
  const [page]=await Product.aggregate(fillStockFirst?[
    ...base,
    {$facet:{
      // Sorting and counting are independent of stock. Stop stock probes as soon as the first page fills.
      items:[{$sort:productSort},...stockProbeStages(lookup),{$match:{out:0}},{$limit:data.limit},details],
      total:[{$count:'count'}],
    }},
  ]:[
    ...base,...(policy.stockDisplay==='last'?stockProbeStages(lookup):[]),
    {$facet:{items:[{$sort:sort},{$skip:skip},{$limit:data.limit},details],total:[{$count:'count'}]}},
  ]);
  const items=page.items,total=page.total[0]?.count||0;
  const missing=Math.min(total,data.limit)-items.length;
  if(fillStockFirst&&missing>0)items.push(...await Product.aggregate([
    {$match:{_id:{$nin:items.map(row=>row._id)}}},...base,
    {$sort:productSort},...stockProbeStages(lookup),{$match:{out:1}},{$limit:missing},details,
  ]));
  const processing=await processingModels(items,policy);
  return {items:items.map(row=>exposed(row,policy,unitPolicy,day,processing)),total,page:data.page};
}
export async function catalogueItem(id,policy,zone,unitPolicy) {
  const day=retailDay(new Date(),zone);
  unitPolicy??=unitPolicyOf(await storeSettings());
  const filter=categoryFilter({},await publicCategories());
  const [row]=await Product.aggregate([{$match:{...filter,_id:new mongoose.Types.ObjectId(id)}},{$project:fields},batchDetails(batchLookup()),
    ...(policy.stockDisplay==='hide'?[{$match:{'batches.0':{$exists:true}}}]:[]),
  ]);
  requireThat(row,404,'Product not found.');
  return exposed(row,policy,unitPolicy,day,await processingModels([row],policy));
}
