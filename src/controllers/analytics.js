import { StoreSettings } from '../models.js';
import { writeCSV } from '../utils/csv.js';
import { renderReport } from '../receipts.js';
import { report } from '../services/analytics.js';

export const getAnalytics = async (req,res) => res.json(await report(req));

export const exportAnalytics = async (req,res) => {
  const { trend } = await report(req);
  const fields = ['period','gross','discount','returns','net','tax','cost','grossProfit','expenses','netProfit'];
  writeCSV(res,'smartmart-report-paise',fields,trend.map(row => fields.map(field => row[field])));
};

export const downloadAnalytics = async (req,res) => {
  const [data, settings] = await Promise.all([report(req),StoreSettings.findOne({ key: 'store' })]);
  renderReport(res,data,settings);
};
