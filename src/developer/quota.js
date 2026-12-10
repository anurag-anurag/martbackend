import { DeveloperAiDay } from './models.js';

const rates = {
  '@cf/meta/llama-3.1-8b-instruct': [25608, 75147],
  '@cf/meta/llama-3.1-8b-instruct-fp8': [13778, 26128],
  '@cf/meta/llama-3.1-8b-instruct-fp8-fast': [4119, 34868],
  '@cf/meta/llama-3.2-1b-instruct': [2457, 18252],
  '@cf/meta/llama-3.2-3b-instruct': [4625, 30475],
};
export const utcDay = (now = new Date()) => now.toISOString().slice(0, 10);
export const cfModel = config => config.AI_MODEL || '@cf/meta/llama-3.1-8b-instruct';
export const cfRate = config => rates[cfModel(config)];
export const cfLimit = config => Math.min(10_000, config.AI_DAILY_NEURON_LIMIT ?? 9_000);
const neurons = (rate, input, output) => Math.ceil((rate[0] * input + rate[1] * output) / 1_000_000);
const dayMs = 86_400_000;
let indexReady;

export function nextQuotaReset(zone, now = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const day = formatter.format(now);
  let lo = +now, hi = lo + 26 * 3_600_000;
  while (hi - lo > 1) {
    const middle = Math.floor((lo + hi) / 2);
    if (formatter.format(middle) === day) lo = middle;
    else hi = middle;
  }
  return new Date(hi);
}

export async function reserveCloudflare(config, body, now = new Date()) {
  const rate = cfRate(config);
  if (!rate) return null;
  indexReady ||= DeveloperAiDay.createIndexes().catch(error => { indexReady = undefined; throw error; });
  await indexReady;
  const _id = utcDay(now);
  // UTF-8 bytes plus room for the provider's chat template bound the text-token estimate.
  const input = Buffer.byteLength(JSON.stringify(body.messages), 'utf8') + 128;
  const output = body.max_tokens;
  const reserved = neurons(rate, input, output);
  try {
    await DeveloperAiDay.updateOne({ _id }, { $setOnInsert: { expiresAt: new Date(+now + 35 * dayMs) } }, { upsert: true });
  } catch (error) { if (error.code !== 11000) throw error; }
  const result = await DeveloperAiDay.updateOne({ _id, used: { $lte: cfLimit(config) - reserved },
    $or: [{ cooldownUntil: { $exists: false } }, { cooldownUntil: { $lte: now } }] }, { $inc: { used: reserved, requests: 1 } });
  if (!result.modifiedCount) {
    await DeveloperAiDay.updateOne({ _id }, { $inc: { limited: 1 } });
    return null;
  }
  return { _id, rate, reserved };
}

export async function settleCloudflare(reservation, { ok, timeout, limited, usage, duration }) {
  if (!reservation) return;
  const { _id, rate, reserved } = reservation;
  const input = usage?.prompt_tokens;
  const output = usage?.completion_tokens;
  const valid = [input, output].every(value => Number.isInteger(value) && value >= 0 && value < 200_000);
  const actual = valid && (input || output) ? neurons(rate, input, output) : reserved;
  await DeveloperAiDay.updateOne({ _id }, { $inc: { used: actual - reserved, input: valid ? input : 0, output: valid ? output : 0,
    measured: valid ? 1 : 0, succeeded: ok ? 1 : 0, failed: ok ? 0 : 1, timeouts: timeout ? 1 : 0,
    limited: limited ? 1 : 0, duration: Math.max(0, Math.round(duration)) }, ...(limited && { $max: { cooldownUntil: new Date(Date.now() + 120_000) } }) });
}
