import { GenerationJob } from '../models/generation-job.js';
import { priceLine,retailDay } from '../../Shared/pricing.mjs';
import mongoose from 'mongoose';
import { Product,InventoryBatch } from '../models.js';
import { escapeRegex,requireThat,sellableFilter } from '../domain.js';
import { publicCategories } from './categories.js';
import { activeProductFields,closeEnough,sorts } from './products.js';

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
async function categoryFilter(data) {
  const categories=await publicCategories();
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
function fuzzyMatch(candidate,words) {
  const terms=[candidate.name,candidate.nameHi,candidate.brand].filter(Boolean).join(' ').toLowerCase().split(/\s+/);
  return words.every(word=>word.length>=3 && terms.some(term=>closeEnough(word,term)||term.includes(word)));
}
export async function catalogue(data,policy,zone) {
  const day=retailDay(new Date(),zone);
  requireThat(policy.prices || (data.min===undefined && data.max===undefined && !data.sort.startsWith('price-') && data.sort!=='discount-desc' && data.mode!=='offers'),400,'Prices are hidden in the showroom.');
  const filter=await categoryFilter(data);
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
  const words=data.q?.toLowerCase().split(/\s+/).filter(Boolean)||[];
  const exact=words.map(word=>({$or:['name','nameHi','sku','brand','scanCodes'].map(field=>({[field]:{$regex:escapeRegex(word),$options:'i'}}))}));
  const [page]=await Product.aggregate([
    ...base,...(exact.length?[{$match:{$and:exact}}]:[]),...stock,
    {$facet:{items:[{$sort:sort},{$skip:skip},{$limit:data.limit}],total:[{$count:'count'}]}},
  ]);
  let items=page.items,total=page.total[0]?.count||0;
  if(!total && words.length) {
    const candidates=await Product.aggregate([...base,...stock,{$sort:sort},{$limit:2000}]);
    const matches=candidates.filter(candidate=>fuzzyMatch(candidate,words));
    total=matches.length;items=matches.slice(skip,skip+data.limit);
  }
  const processing=await processingModels(items,policy);
  return {items:items.map(row=>exposed(row,policy,day,processing)),total,page:data.page};
}
export async function catalogueItem(id,policy,zone) {
  const day=retailDay(new Date(),zone);
  const filter=await categoryFilter({});
  const [row]=await Product.aggregate([{$match:{...filter,_id:new mongoose.Types.ObjectId(id)}},{$project:fields},...availabilityStages(),{$match:stockFilter(policy,'all')}]);
  requireThat(row,404,'Product not found.');
  return exposed(row,policy,day,await processingModels([row],policy));
}
