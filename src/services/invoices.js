import PDFDocument from "pdfkit";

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
export function renderInvoice(res, sale, payments, zone) {
  res.type('application/pdf').attachment(sale.number + '.pdf');
  writeInvoiceTo(res,sale,payments,zone);
}
export function writeInvoiceTo(stream,sale,payments,zone) {
  const document = documentFor(stream);
  const format = (value) => amount(value, sale.invoice.currency);
  heading(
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
    .text(new Date(sale.createdAt).toLocaleString("en-IN", { timeZone: zone }))
    .moveDown();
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
          (payment.reference ? "  " + payment.reference : ""),
      ),
    );
  for (const refund of sale.refunds)
    document.text(
      "Refund  " + format(refund.net + refund.tax) + "  " + refund.reason,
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
