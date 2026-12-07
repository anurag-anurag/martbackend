import crypto from 'node:crypto';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export const requireThat = (test, status, message) => {
  if (!test) throw new HttpError(status, message);
};
export const publicId = () => crypto.randomBytes(7).toString('hex').toUpperCase();
export const shortCode = (len = 5) => Array.from({ length: len }, () => crypto.randomInt(0, 36).toString(36).toUpperCase()).join('');
export const invoiceCode = (prefix = 'SM', yyyymmdd = '') => {
  const cleanPrefix = String(prefix || 'SM').trim() || 'SM';
  const digits = String(yyyymmdd).replaceAll('-', '');
  const yymm = digits.slice(2, 6);
  const randLen = Math.max(4, 12 - cleanPrefix.length - 1 - yymm.length);
  return `${cleanPrefix}-${yymm}${shortCode(randLen)}`;
};
export const fingerprint = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const equalId = (a, b) => String(a) === String(b);
export const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function prorate(amount, part, whole) {
  requireThat(Number.isSafeInteger(amount) && Number.isSafeInteger(part) && Number.isSafeInteger(whole) && whole > 0 && amount >= 0 && part >= 0, 422, 'Invalid monetary calculation.');
  const result = Number((BigInt(amount) * BigInt(part) + BigInt(whole) / 2n) / BigInt(whole));
  requireThat(Number.isSafeInteger(result), 422, 'Amount exceeds the supported range.');
  return result;
}
export const lineCost = (unitPrice, quantity) => prorate(unitPrice, quantity, 1000);
export const share = (amount, offset, count, total) => prorate(amount, offset + count, total) - prorate(amount, offset, total);
export function lineTotals(unitPrice, quantity, discountRate, taxRate) {
  const gross = lineCost(unitPrice, quantity);
  const discount = prorate(gross, discountRate, 10000);
  const net = gross - discount;
  const tax = prorate(net, taxRate, 10000);
  return { gross, discount, net, tax, total: net + tax };
}
export function summary({ gross = 0, discount = 0, net = 0, tax = 0, cost = 0, expenses = 0, returns = 0 } = {}) {
  return { gross, discount, net, tax, cost, expenses, returns, grossProfit: net - cost, netProfit: net - cost - expenses };
}
export const sellableFilter = (today = new Date()) => ({
  $or: [{ expiresAt: { $gt: today } }, { expiresAt: null }],
});
export const dateKey = (date, zone) => new Intl.DateTimeFormat('sv-SE', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(date);
export function localDayStart(day, zone) {
  const utc = new Date(day + 'T00:00:00.000Z');
  requireThat(Number.isFinite(+utc) && utc.toISOString().slice(0, 10) === day, 400, 'Invalid date.');
  const offset = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(utc)
    .find(part => part.type === 'timeZoneName').value.match(/([+-])(\d\d):(\d\d)/);
  const minutes = offset ? (Number(offset[2]) * 60 + Number(offset[3])) * (offset[1] === '-' ? -1 : 1) : 0;
  return new Date(+utc - minutes * 60000);
}
export function windowOf(query, zone, now = new Date()) {
  const fallback = dateKey(new Date(+now - 29 * 86400000), zone);
  const from = query.from || fallback;
  const to = query.to || dateKey(now, zone);
  requireThat(typeof from === 'string' && typeof to === 'string', 400, 'Invalid date range.');
  const start = localDayStart(from, zone);
  localDayStart(to, zone);
  const next = new Date(Date.parse(to + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const end = localDayStart(next, zone);
  requireThat(end > start && end - start <= 367 * 86400000, 400, 'Choose a date range of up to one year.');
  return { start, end };
}
