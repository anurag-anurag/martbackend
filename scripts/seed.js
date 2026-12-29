import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { getConfig } from '../src/config.js';
import { connect,transaction } from '../src/db.js';
import { checkout } from '../src/sales.js';
import { addStock } from '../src/inventory.js';
import { hashPassword } from '../src/auth.js';
import { scanAlerts,stockAlerts } from '../src/notifications.js';
import { lineCost,lineTotals,dateKey,localDayStart } from '../src/domain.js';
import { Bootstrap,Category,Customer,Expense,Payment,Product,Purchase,Sale,StoreSettings,Supplier,User } from '../src/models.js';
import { demoCategories } from './seed-data.js';

const config = getConfig();
const uri = new URL(config.MONGODB_URI);
if (config.NODE_ENV !== 'development' || !['127.0.0.1','localhost'].includes(uri.hostname) || !uri.pathname.endsWith('_demo')) {
  throw new Error('Demo seeds require NODE_ENV=development and a loopback MongoDB database ending in _demo.');
}
const slugOf = name => name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
const cutoff = offset => {
  const day = dateKey(new Date(Date.now() + offset * 86400000),config.STORE_TIMEZONE);
  return localDayStart(day,config.STORE_TIMEZONE);
};
try {
  await connect(config);
  if (await Bootstrap.exists({key:'demo-seed-v1'})) {
    console.log('Demo sample catalogue already seeded.');
  } else {
    const actor = await User.findOneAndUpdate({email:'seed-actor@example.invalid'},{
      $setOnInsert:{ name:'Demo seed history',role:'Admin',active:false,passwordHash:await hashPassword(randomBytes(36).toString('hex')) },
    },{upsert:true,returnDocument:'after'});
    const suppliers = await Promise.all([
      ['Demo · North Bazaar Supply','Meera Patel'],['Demo · Kitchen and Home Trade','Nikhil Rao'],['Demo · Green Lane Distributors','Asha Verma'],['Demo · Heritage Accessories','Anita Shah'],
    ].map(([name,contact],index) => Supplier.findOneAndUpdate({name},{$setOnInsert:{name,contact,email:'demo'+index+'@example.invalid'}},{upsert:true,returnDocument:'after'})));
    const products = [];
    for (const [categoryIndex,[name,nameHi,icon,children,items]] of demoCategories.entries()) {
      const slug = slugOf(name);
      const category = await Category.findOneAndUpdate({slug},{$setOnInsert:{name,nameHi,icon,sort:categoryIndex,description:name+' at SmartMart.'}},{upsert:true,returnDocument:'after'});
      const subcategories = await Promise.all(children.map(([name,nameHi],i) => Category.findOneAndUpdate({slug:slug+'-'+slugOf(name)},{
        $setOnInsert:{name,nameHi,icon,parent:category.id,sort:i,description:name+' in '+category.name+'.'},
      },{upsert:true,returnDocument:'after'})));
      for (const [i,[name,nameHi,value,child,unit = /\b\d+\s*(kg|g)\b/.test(name) ? 'packet' : 'piece']] of items.entries()) {
        const sku = 'DEMO-' + String(products.length + 1).padStart(3,'0');
        const barcode = String(299100100000 + products.length);
        const price = value * 100;
        const supplier = suppliers[categoryIndex % suppliers.length];
        const row = await Product.findOneAndUpdate({sku},{$setOnInsert:{
          sku,barcode,scanCodes:[barcode],name,nameHi,category:category.id,subcategory:subcategories[child].id,
          description:name+' is a sample listing for this demonstration catalogue.',
          images:['/media/'+icon+'-'+(i%4+1)+'.svg','/media/'+icon+'-'+((i+1)%4+1)+'.svg'],
          brand:['Bazaar Select','Homefield','Green Lane','Everyday House'][categoryIndex%4],
          unit,purchasePrice:Math.round(price*.67),price,mrp:Math.round(price*1.12),discount:(i+categoryIndex)%5 === 0 ? 1000 : 0,tax:500,
          quantity:0,threshold:5000,supplier:supplier.id,featured:i === 0 || (categoryIndex < 3 && i === 2),demo:true,
          ...(icon === 'jewellery' && i === 0 && {variants:[{key:'rose-gold',name:'Rose gold',barcode:barcode+'5',price:price+1500}]}),
        }},{upsert:true,returnDocument:'after'});
        if (row.variants.length && !row.scanCodes.includes(row.variants[0].barcode)) {
          row.scanCodes.push(row.variants[0].barcode);
          await row.save();
        }
        products.push(row);
      }
    }
    for (const [i,supplier] of suppliers.entries()) {
      const invoice = 'DEMO-PO-00' + (i + 1);
      await transaction(async session => {
        if (await Purchase.exists({invoice}).session(session)) return;
        const lines = products.filter(product => String(product.supplier) === supplier.id).flatMap((product,index) => {
          if (index === 3) return [];
          const batch = { product:product.id,variant:'',quantity:index === 2 ? 4000 : (25 + index * 3) * 1000,unitCost:product.purchasePrice,
            batch:'DEMO-B' + product.sku.slice(-3),manufacturedAt:cutoff(-45),
            ...(index === 4 && {expiresAt:cutoff(12)}),...(index === 5 && {expiresAt:cutoff(-2)}) };
          return product.variants.length ? [batch,{...batch,batch:batch.batch+'-V',variant:product.variants[0].key,quantity:8000}] : [batch];
        });
        const total = lines.reduce((sum,line) => sum+lineCost(line.unitCost,line.quantity),0);
        const [purchase] = await Purchase.create([{supplier:supplier.id,invoice,status:'received',lines,total,receivedAt:cutoff(-24),dueAt:cutoff(i === 0 ? -2 : 15),actor:actor.id}],{session});
        for (const line of lines) {
          const product = await Product.findById(line.product).session(session);
          await addStock(product,line,{session,type:'purchase',actor:actor.id,purchase:purchase.id,supplier:supplier.id,reference:invoice});
        }
        await Payment.create([{type:'supplier',method:'upi',amount:Math.floor(total*.45),purchase:purchase.id,supplier:supplier.id,actor:actor.id,reference:'DEMO-PAY-'+i}],{session});
      });
    }
    const customer = await Customer.findOneAndUpdate({email:'demo-shopper@example.invalid'},{
      $setOnInsert:{name:'Demo Shopper',email:'demo-shopper@example.invalid'},
    },{upsert:true,returnDocument:'after'});
    const settings = await StoreSettings.findOne({key:'store'});
    for (let i = 0; i < 24; i++) {
      const key = 'd1e00200-7eed-4100-8000-' + String(i).padStart(12,'0');
      if (await Sale.exists({key})) continue;
      const selected = products.filter(product => product.featured && product.threshold !== 0);
      const rows = [selected[i % selected.length],selected[(i+3) % selected.length]];
      const items = rows.map(product => ({ product:product.id,variant:'',quantity:1000,discount:0 }));
      const total = rows.reduce((sum,row) => sum+lineTotals(row.price,1000,row.discount,settings.taxEnabled ? row.tax : 0).total,0);
      const sellable = await Product.find({_id:{$in:rows.map(row=>row.id)}});
      if (sellable.some(item => !item.quantity)) continue;
      const {document} = await checkout({key,customer:i%4 === 0 ? customer.id : undefined,items,payments:[{method:['cash','upi','card'][i%3],amount:total,reference:'DEMO-SALE-'+i}]},actor.id,config.STORE_TIMEZONE);
      const createdAt = new Date(+cutoff(-Math.floor(i*.9)) + (10 + i%6)*3600000);
      await Sale.collection.updateOne({_id:document._id},{$set:{createdAt}});
      await Payment.collection.updateMany({sale:document._id},{$set:{createdAt}});
    }
    for (const [i,[description,category,amount]] of [['Demo · Shop rent','Rent',440000],['Demo · Counter supplies','Supplies',83500],['Demo · Power bill','Utilities',192500],['Demo · Local transport','Delivery',51000]].entries()) {
      await Expense.updateOne({description},{$setOnInsert:{description,category,amount,method:i%2 ? 'cash' : 'upi',date:cutoff(-i*5),actor:actor.id}},{upsert:true});
    }
    await StoreSettings.updateOne({key:'store'},{$set:{demo:true}});
    await stockAlerts(null,products.map(product => product.id));
    await scanAlerts(null,config.STORE_TIMEZONE);
    await Bootstrap.updateOne({key:'demo-seed-v1'},{$setOnInsert:{key:'demo-seed-v1'}},{upsert:true});
    console.log(products.length+' demo products, categories, suppliers, purchases, sales, expenses and alerts are ready.');
  }
} finally {
  await mongoose.disconnect();
}
