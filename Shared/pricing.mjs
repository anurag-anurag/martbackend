export const divider=(value,numer,denom)=>Number((BigInt(value)*BigInt(numer)+BigInt(denom)/2n)/BigInt(denom));
export const retailDay=(date=new Date(),zone='Asia/Kolkata')=>new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
export const offerActive=(product,day=retailDay())=>(!product.offerStart||product.offerStart<=day)&&(!product.offerEnd||product.offerEnd>=day);
export function priceLine(product,variant='',quantity=1000,taxRate=0,manual=0,day=retailDay()) {
  const variantPrice=product.variants?.find(row=>row.key===variant)?.price;
  const base=variantPrice??product.price;
  if(!Number.isSafeInteger(base)||base<0)return null;
  const mrp=variantPrice===undefined&&Number.isSafeInteger(product.mrp)&&product.mrp>0?product.mrp:0;
  const direct=product.pricingMode==='selling';
  const active=offerActive(product,day);
  const legacyRate=direct?0:Math.max(0,product.discount||0);
  const saleUnit=direct?(active||!mrp?base:mrp):base-divider(base,legacyRate,10000);
  const originalUnit=mrp>saleUnit?mrp:saleUnit;
  const original=divider(originalUnit,quantity,1000);
  const gross=divider(direct?originalUnit:base,quantity,1000);
  const retailNet=direct?divider(saleUnit,quantity,1000):gross-divider(gross,legacyRate,10000);
  const net=gross-Math.max(gross-retailNet,divider(gross,manual,10000));
  const discount=gross-net;
  const gst=divider(net,taxRate,10000);
  return {unitPrice:base,sellingPrice:saleUnit,originalUnit,original,gross,discount,net,gst,tax:gst,total:net+gst,
    savings:Math.max(0,original-net),percent:originalUnit===saleUnit?0:divider(originalUnit-saleUnit,100,originalUnit),
    offerTitle:active&&originalUnit>saleUnit?product.offerTitle:undefined,offerEnd:active&&originalUnit>saleUnit?product.offerEnd:undefined};
}
