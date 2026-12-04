import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import { sunDisc,sunHorizon,sunRays } from "../../Shared/surya-brand.mjs";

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
  visible.items = sale.items.map(item => withoutCost(item, true));
  visible.refunds = sale.refunds.map(refund => ({ ...withoutCost(refund), items: refund.items.map(item => withoutCost(item)) }));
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
function documentBrand(document,name,details) {
  const x=document.x,y=document.y;
  document.save().translate(x,y).scale(.57)
    .lineCap('round').lineWidth(2.8).path(sunDisc).stroke('#302414')
    .path(sunRays).stroke('#302414').path(sunHorizon).stroke('#302414').restore();
  document.fillColor('#231e18').font('Helvetica-Bold').fontSize(20)
    .text(name||'Store',x+52,y+2,{width:document.page.width-x-94});
  if(details)document.font('Helvetica').fontSize(9).fillColor('#51483d').text(details);
  document.x=x;
  document.y=Math.max(document.y,y+42)+14;
}

export async function renderShoppingSummary(res,request,store,name,qr,zone) {
  const graphic=qr?await QRCode.toBuffer(request.code,{margin:3,width:320,errorCorrectionLevel:'M'}):null;
  const document=openReport(res,'shopping-summary-'+request.code);
  const format=value=>typeof value==='number'?amount(value,request.currency):'Unavailable';
  documentBrand(document,store?.name,[store?.address,store?.phone].filter(Boolean).join(' | '));
  document.fillColor('#231e18').fontSize(15).font('Helvetica-Bold').text('Shopping Summary - Payment Pending');
  document.fontSize(10).font('Helvetica').moveDown(.5).text('Reference  '+request.code)
    .text(new Date(request.createdAt).toLocaleString('en-IN',{timeZone:zone}));
  if(name)document.text('Customer  '+name);
  if(graphic){document.moveDown(.5).image(graphic,document.x,document.y,{width:110});document.moveDown();}
  document.moveDown().font('Helvetica-Bold').text('Shopping items').moveDown(.5);
  for(const item of request.items){
    document.font('Helvetica-Bold').text(item.name);
    document.font('Helvetica').text(item.quantity/1000+' x '+format(item.unitPrice)+'  |  '+format(item.total)).moveDown(.55);
  }
  document.moveDown(.6).font('Helvetica-Bold').fontSize(13).text('Estimated total  '+format(request.estimatedTotal),{align:'right'});
  document.moveDown(.8).font('Helvetica').fontSize(9).text('Show this summary at the counter. The final invoice reflects the prices and quantities confirmed at payment.');
  document.end();
}

export function renderInvoice(res, sale, payments, zone, options) {
  res.type('application/pdf').attachment(sale.number + '.pdf');
  writeInvoiceTo(res,sale,payments,zone,options);
}
export function writeInvoiceTo(stream,sale,payments,zone,{customerView=false}={}) {
  const document = documentFor(stream);
  const format = (value) => amount(value, sale.invoice.currency);
  documentBrand(
    document,
    sale.invoice.name,
    [
      sale.invoice.address,
      sale.invoice.phone,
      sale.invoice.taxEnabled &&
        sale.invoice.taxId &&
        "GSTIN " + sale.invoice.taxId,
    ]
      .filter(Boolean)
      .join(" | "),
  );
  document
    .fillColor("#142219")
    .fontSize(15)
    .text("Invoice " + sale.number);
  document
    .fontSize(10)
    .font("Helvetica").text(new Date(sale.createdAt).toLocaleString("en-IN", { timeZone: zone }));
  if(sale.buyer?.name)document.text('Customer  '+sale.buyer.name+(sale.buyer.mobile?'  |  ******'+sale.buyer.mobile.slice(-4):''));
  document.text(payments.some(row=>row.method==='credit'&&row.type==='sale')?'Payment status  Credit recorded':'Payment status  Paid').moveDown();
  sale.items.forEach((item) => {
    document
      .font("Helvetica-Bold")
      .text(item.name + (item.variant ? " / " + item.variant : ""));
    document
      .font("Helvetica")
      .text(
        item.quantity / 1000 +
          " " +
          item.unit +
          " x " +
          format(item.sellingPrice ?? item.unitPrice) +
          (item.originalUnit > (item.sellingPrice ?? item.unitPrice) ? "   |   MRP " + format(item.originalUnit) : "") +
          "   |   Discount " +
          format(Math.max(item.customerSavings||0,item.discount)) +
          (sale.invoice.taxEnabled ? "   |   GST " + format(item.tax) : "") +
          "   |   " +
          format(item.net + item.tax),
      )
      .moveDown(0.55);
  });
  const discount=sale.items.reduce((sum,item)=>sum+Math.max(item.customerSavings||0,item.discount),0);
  document.moveDown().text("Before discounts  " + format(sale.net+discount), {align:"right"});
  document.text("Discounts and savings  " + format(discount), {align:"right"});
  if (sale.invoice.taxEnabled)
    document.text("GST  " + format(sale.tax), { align: "right" });
  document
    .fontSize(15)
    .text("Total  " + format(sale.total), { align: "right" })
    .moveDown();
  document.fontSize(10);
  payments
    .filter((payment) => payment.type === "sale")
    .forEach((payment) =>
      document.text(
        "Recorded " +
          payment.method.toUpperCase() +
          "  " +
          format(payment.amount) +
          (!customerView&&payment.reference ? "  " + payment.reference : ""),
      ),
    );
  for (const refund of sale.refunds)
    document.text(
      "Refund  " + format(refund.net + refund.tax) + (!customerView&&refund.reason?"  "+refund.reason:""),
    );
  document.moveDown().text(sale.invoice.footer || "");
  document.end();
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
