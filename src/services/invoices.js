import PDFDocument from "pdfkit";
import { readFileSync } from "node:fs";

const amount = (value, currency = "INR") =>
  currency +
  " " +
  (value / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
export function keepInvoiceSafe(sale) {
  const visible = { ...sale };
  delete visible.cost;
  delete visible.fingerprint;
  delete visible.key;
  const withoutCost = (row, removeAllocations = false) => {
    const copy = { ...row };
    delete copy.cost;
    if (removeAllocations) delete copy.allocations;
    return copy;
  };
  visible.items = (sale.items || []).map(item => withoutCost(item, true));
  visible.refunds = (sale.refunds || []).map(refund => ({ ...withoutCost(refund), items: (refund.items || []).map(item => withoutCost(item)) }));
  if (sale.originalBill) {
    visible.originalBill = {
      ...withoutCost(sale.originalBill),
      items: (sale.originalBill.items || []).map(item => withoutCost(item)),
    };
  }
  return visible;
}
function documentFor(stream) {
  const document = new PDFDocument({
    size: "A4",
    margin: 42,
    bufferPages: true,
  });
  document.pipe(stream);
  return document;
}
function openReport(res, name) {
  res.type('application/pdf').attachment(name + '.pdf');
  return documentFor(res);
}
function heading(document, title, description) {
  document.fillColor("#223b38").fontSize(23).font("Helvetica-Bold").text(title);
  document
    .fillColor("#526360")
    .fontSize(10)
    .font("Helvetica")
    .text(description)
    .moveDown(1.4);
}
const goldenLogo=readFileSync(new URL('../assets/golden-surya.png',import.meta.url));
const ink='#211D2C', purple='#342C40', cream='#FFF8E7', gold='#E8B574';
const muted='#66584B', border='#E5D9C7', pale='#FFFCF5', white='#FFFFFF';
const padding=42;
const width=doc=>doc.page.width-padding*2;
const date=(value,zone)=>new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:zone}).format(new Date(value));

function text(doc,value,x,y,span,{size=10,color=ink,bold=false,align='left',height}={}) {
  return doc.font(bold?'Helvetica-Bold':'Helvetica').fontSize(size).fillColor(color)
    .text(String(value),x,y,{width:span,align,...(height&&{height,ellipsis:true})});
}
function header(doc,{store,contacts,title,badge}) {
  const w=width(doc),right=padding+w;
  doc.roundedRect(padding,42,w,132,13).fill(ink);
  doc.roundedRect(padding+15,57,58,54,11).fill(cream);
  doc.image(goldenLogo,padding+20,65,{fit:[48,38],align:'center',valign:'center'});
  const brand=padding+86;
  text(doc,store||'Store',brand,60,w-105,{size:20,color:white,bold:true,height:45});
  if(contacts)text(doc,contacts,brand,103,w-105,{size:9,color:'#E5D8F3',height:22});
  text(doc,title,padding+16,140,w-170,{size:20,color:white,bold:true,height:26});
  doc.roundedRect(right-147,131,132,28,8).fill(gold);
  text(doc,badge,right-144,140,126,{size:9,bold:true,align:'center',height:11});
  doc.x=padding;
  doc.y=188;
}
function field(doc,label,value,x,y,w) {
  text(doc,label,x,y,w,{size:8,bold:true,color:purple,height:11});
  text(doc,value,x,y+14,w,{size:10,height:30});
}
function details(doc,{referenceLabel,reference,created,buyer}) {
  const w=width(doc),x=padding+13,gap=16,y=doc.y;
  doc.roundedRect(padding,y,w,buyer?82:56,9).fill(pale);
  field(doc,referenceLabel,reference,x,y+10,w*.56);
  field(doc,'DATE AND TIME',created,padding+w*.60,y+10,w*.35);
  if(buyer)field(doc,'CUSTOMER',buyer,x,y+44,w-gap*2);
  doc.x=padding;
  doc.y=y+(buyer?100:74);
}
function space(doc,height) {
  if(doc.y+height<=doc.page.height-padding-30)return false;
  doc.addPage();
  doc.x=padding;
  doc.y=padding;
  return true;
}
function lineTable(doc,items) {
  const w=width(doc),x=padding+6;
  const columns=[
    {title:'ITEM',x,width:w*.31},
    {title:'QTY',x:padding+w*.33,width:w*.11,align:'right'},
    {title:'MRP',x:padding+w*.45,width:w*.125,align:'right'},
    {title:'RATE',x:padding+w*.585,width:w*.125,align:'right'},
    {title:'DISCOUNT',x:padding+w*.72,width:w*.125,align:'right'},
    {title:'AMOUNT',x:padding+w*.855,width:w*.135,align:'right'},
  ];
  const drawHeading=()=>{
    const y=doc.y;
    doc.roundedRect(padding,y,w,28,6).fill(purple);
    for(const column of columns)text(doc,column.title,column.x,y+10,column.width,{size:7.8,bold:true,color:white,align:column.align,height:11});
    doc.y=y+28;
  };
  drawHeading();
  items.forEach((line,index)=>{
    const labelHeight=doc.font('Helvetica-Bold').fontSize(9.5).heightOfString(line.name,{width:columns[0].width});
    const notesHeight=line.notes?doc.font('Helvetica').fontSize(7.8).heightOfString(line.notes,{width:columns[0].width}):0;
    const values=[line.quantity,line.mrp||line.unitPrice,line.unitPrice,line.discount||'—',line.amount];
    const valueHeight=Math.max(...values.map((value,i)=>doc.font(i===4?'Helvetica-Bold':'Helvetica').fontSize(8.2)
      .heightOfString(String(value),{width:columns[i+1].width})));
    const height=Math.max(32,labelHeight+notesHeight+18,valueHeight+16);
    if(space(doc,height+28))drawHeading();
    const y=doc.y;
    if(index%2===0)doc.rect(padding,y,w,height).fill(pale);
    doc.moveTo(padding,y+height).lineTo(padding+w,y+height).strokeColor(border).lineWidth(.5).stroke();
    text(doc,line.name,x,y+8,columns[0].width,{size:9.5,bold:true});
    if(line.notes)text(doc,line.notes,x,y+10+labelHeight,columns[0].width,{size:7.8,color:muted});
    for(const [offset,value] of values.entries()){
      const column=columns[offset+1];
      text(doc,value,column.x,y+8,column.width,{size:8.2,color:offset===1?muted:ink,bold:offset===4,align:'right'});
    }
    doc.x=padding;
    doc.y=y+height;
  });
  doc.y+=17;
}
function totals(doc,rows,label,value) {
  const w=width(doc),span=228,x=padding+w-span;
  space(doc,rows.length*20+68);
  for(const [key,amount] of rows){
    const y=doc.y;
    text(doc,key,x,y,120,{size:9,color:muted});
    text(doc,amount,x+125,y,span-125,{size:9,align:'right'});
    doc.y=y+20;
  }
  const y=doc.y;
  doc.roundedRect(x-10,y,span+10,38,7).fill(cream);
  text(doc,label,x+3,y+13,106,{size:11,bold:true});
  text(doc,value,x+109,y+12,span-121,{size:12,bold:true,align:'right'});
  doc.x=padding;
  doc.y=y+52;
}
function note(doc,value) {
  const w=width(doc);
  const height=doc.font('Helvetica').fontSize(9).heightOfString(value,{width:w});
  space(doc,height+6);
  text(doc,value,padding,doc.y,w,{size:9,color:muted});
  doc.y+=5;
}
function finish(doc,title) {
  const pages=doc.bufferedPageRange();
  for(let index=0;index<pages.count;index++){
    doc.switchToPage(pages.start+index);
    const w=width(doc),y=doc.page.height-padding-17;
    doc.moveTo(padding,y-7).lineTo(padding+w,y-7).lineWidth(.5).strokeColor(border).stroke();
    text(doc,title,padding,y,w-70,{size:8,color:muted,height:10});
    text(doc,(index+1)+' / '+pages.count,padding+w-60,y,60,{size:8,color:muted,align:'right',height:10});
  }
  doc.end();
}

export async function renderShoppingSummary(res,request,store,name,_qr,zone) {
  const document=openReport(res,'shopping-summary-'+request.code);
  const format=value=>typeof value==='number'?amount(value,request.currency):'Unavailable';
  header(document,{store:store?.name,contacts:[store?.address,store?.phone].filter(Boolean).join(' | '),
    title:'Shopping Summary',badge:'PAYMENT PENDING'});
  details(document,{referenceLabel:'SHOPPING REFERENCE',reference:request.code,created:date(request.createdAt,zone),buyer:name});
  lineTable(document,request.items.map(item=>{
    const qtyUnits=Math.max(1,(item.sellQuantity??item.quantity)/1000);
    const mrpUnit=item.originalUnit||(item.discount>0?item.unitPrice+Math.round(item.discount/qtyUnits):item.unitPrice);
    const variantLabel=item.variantName||item.variant||'';
    return {
      name:[item.name,variantLabel].filter(Boolean).join(' — '),
      quantity:item.sellUnit&&item.sellUnitName&&item.conversion&&item.conversion!==1000
        ?`${(item.sellQuantity??item.quantity)/1000} ${item.sellUnitName} (${item.quantity/1000})`
        :item.quantity/1000,
      mrp:format(mrpUnit),
      unitPrice:format(item.unitPrice),
      discount:item.discount>0?format(item.discount):'—',
      amount:format(item.total),
      notes:[item.variantSku&&'SKU '+item.variantSku,item.appliedOffer].filter(Boolean).join(' | ')||undefined,
    };
  }));
  const summaryDiscount=Math.max(request.totalSavings||0,request.items.reduce((sum,item)=>sum+(item.discount||0),0));
  const summaryRows=[];
  if(typeof request.estimatedTotal==='number'){
    if(summaryDiscount>0)summaryRows.push(['Before discounts',format(request.originalTotal||(request.estimatedTotal+summaryDiscount))]);
    summaryRows.push(['Total discount',format(summaryDiscount)]);
  }
  totals(document,summaryRows,'Estimated total',format(request.estimatedTotal));
  note(document,'Payment pending. Show this summary at the counter. The final invoice reflects the prices and quantities confirmed at payment.');
  finish(document,'Shopping summary | Payment pending');
}

export function renderInvoice(res,sale,payments,zone,options) {
  res.type('application/pdf').attachment(sale.number+'.pdf');
  writeInvoiceTo(res,sale,payments,zone,options);
}
export function writeInvoiceTo(stream,sale,payments,zone,{customerView=false}={}) {
  const document=documentFor(stream);
  const format=value=>amount(value,sale.invoice.currency);
  const refunded=(sale.refunds||[]).reduce((total,refund)=>total+refund.net+refund.tax,0);
  const revisions=sale.revisions||[];
  const edited=revisions.length>0;
  const status=refunded>0 ? (refunded>=sale.total?'REFUNDED':'PARTIAL REFUND')
    : edited&&sale.total===0 ? 'UPDATED · CANCELLED'
    : payments.some(row=>row.method==='credit'&&row.type==='sale') ? (edited?'CREDIT (UPDATED)':'CREDIT RECORDED')
    : (edited?'PAID (UPDATED)':'PAID');
  header(document,{store:sale.invoice.name,contacts:[sale.invoice.address,sale.invoice.phone,
    sale.invoice.taxEnabled&&sale.invoice.taxId&&'GSTIN '+sale.invoice.taxId].filter(Boolean).join(' | '),
    title:sale.invoice.taxEnabled?'Tax Invoice':'Sales Invoice',badge:status});
  const buyer=sale.buyer?.name&&(sale.buyer.name+(sale.buyer.mobile?' | ******'+sale.buyer.mobile.slice(-4):''));
  const createdText=edited&&sale.lastEditedAt
    ? `${date(sale.createdAt,zone)}\nUpdated ${date(sale.lastEditedAt,zone)}`
    : date(sale.createdAt,zone);
  details(document,{referenceLabel:'INVOICE NUMBER',reference:sale.number,created:createdText,buyer});
  if(sale.items.length){
    lineTable(document,sale.items.map(item=>{
      const unit=item.sellingPrice??item.unitPrice;
      const savings=Math.max(item.customerSavings||0,item.discount||0);
      const hasPack=item.sellUnit&&item.sellUnitName&&item.conversion&&item.conversion!==1000;
      const qtyUnits=Math.max(1,(item.sellQuantity??item.quantity)/1000);
      const mrpUnit=item.originalUnit||(savings>0?unit+Math.round(savings/qtyUnits):unit);
      const displayQty=hasPack
        ?`${(item.sellQuantity??item.quantity)/1000} ${item.sellUnitName} (${item.quantity/1000} ${item.unit||''})`
        :item.quantity/1000+(item.unit?' '+item.unit:'');
      const variantLabel=item.variantName||item.variant||'';
      return {name:[item.name,variantLabel].filter(Boolean).join(' — '),quantity:displayQty,
        mrp:format(mrpUnit),unitPrice:format(unit),discount:savings>0?format(savings):'—',amount:format(item.net+item.tax),
        notes:[(item.variantSku||item.sku)&&'SKU '+(item.variantSku||item.sku),item.appliedOffer,mrpUnit>unit&&('MRP '+format(mrpUnit)+' -> Rate '+format(unit)),savings>0&&'Saved '+format(savings),
          sale.invoice.taxEnabled&&'GST '+format(item.tax)].filter(Boolean).join(' | ')};
    }));
  } else {
    note(document,'All items from the original bill were removed during the post-billing update.');
  }
  const discount=sale.items.reduce((sum,item)=>sum+Math.max(item.customerSavings||0,item.discount||0),0);
  const totalBase=sale.items.reduce((sum,item)=>sum+item.quantity,0)/1000;
  const rows=[['Total base quantity',String(totalBase)],['MRP total (before discount)',format(sale.net+discount)],['Total discount saved',format(discount)]];
  if(sale.invoice.taxEnabled)rows.push(['GST',format(sale.tax)]);
  totals(document,rows,edited?'Updated invoice total':'Invoice total',format(sale.total));
  if(edited){
    const originalTotal=sale.originalBill?.total??sale.total;
    const adjusted=revisions.reduce((sum,rev)=>sum+(rev.adjustmentAmount||0),0);
    note(document,`Bill updated: Original completed total ${format(originalTotal)} -> Updated total ${format(sale.total)} (Adjusted ${format(adjusted)})`);
    for(const rev of revisions){
      const when=rev.editedAt?date(rev.editedAt,zone):'';
      const methodLabel=rev.refundMethod?rev.refundMethod.toUpperCase():'ADJUSTMENT';
      note(document,`Update ${when}: Adjusted ${format(rev.adjustmentAmount||0)} via ${methodLabel}${!customerView&&rev.reason?' | '+rev.reason:''}`);
      for(const removed of rev.removedItems||[]){
        const label=[removed.name,removed.variantName||removed.variant].filter(Boolean).join(' — ');
        const hasRemovedPack=removed.sellUnit&&removed.sellUnitName&&removed.conversion&&removed.conversion!==1000;
        const removedQtyText=hasRemovedPack
          ?`${(removed.removedSellQuantity??removed.removedQuantity)/1000} ${removed.sellUnitName}`
          :`${removed.removedQuantity/1000}${removed.unit?' '+removed.unit:''}`;
        const statusWord=removed.newQuantity===0?'Removed':'Reduced';
        note(document,`  • ${statusWord}: ${label} (${removedQtyText}) · -${format(removed.removedAmount||0)}`);
      }
    }
  }
  for(const payment of payments.filter(row=>row.type==='sale')){
    note(document,'Recorded '+payment.method.toUpperCase()+'  '+format(payment.amount)
      +(!customerView&&payment.reference?' | '+payment.reference:''));
  }
  for(const refund of sale.refunds||[]){
    note(document,'Refund  '+format(refund.net+refund.tax)+(!customerView&&refund.reason?' | '+refund.reason:''));
  }
  if(sale.invoice.footer)note(document,sale.invoice.footer);
  finish(document,'Invoice '+sale.number);
}
export function renderReport(res, data, settings) {
  const document = openReport(res, "smartmart-report");
  const format = (value) => amount(value, settings.currency);
  heading(
    document,
    settings.name,
    "Profit and loss   |   " + data.from + " to " + data.to,
  );
  const labels = {
    gross: "Gross sales before returns",
    discount: "Sales discounts",
    returns: "Returns excluding GST",
    net: "Net sales",
    tax: "GST collected net of refunds",
    cost: "Cost of goods sold",
    grossProfit: "Gross profit",
    expenses: "Operating expenses",
    netProfit: "Net operating profit",
  };
  for (const [key, label] of Object.entries(labels))
    document.text(label + "     " + format(data.totals[key])).moveDown(0.35);
  document
    .moveDown()
    .fontSize(14)
    .text("Period breakdown")
    .moveDown(0.5)
    .fontSize(10);
  for (const row of data.trend)
    document.text(
      row.period +
        "   |   Sales " +
        format(row.net) +
        "   |   Expenses " +
        format(row.expenses) +
        "   |   Profit " +
        format(row.netProfit),
    );
  document
    .moveDown()
    .fontSize(14)
    .text("Stock valuation")
    .moveDown(0.5)
    .fontSize(10);
  document.text(
    "Purchase value " +
      format(data.stock.purchaseValue) +
      "   |   Retail value " +
      format(data.stock.retailValue),
  );
  document.end();
}
