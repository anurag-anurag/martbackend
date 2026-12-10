import { createInterface } from 'node:readline/promises';
import process, { stdin, stdout } from 'node:process';
import console from 'node:console';
import { Buffer } from 'node:buffer';
import { URL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import mongoose from 'mongoose';
import { z } from 'zod';
import { getConfig } from '../src/config.js';
import { issueDeveloperInvite, provisionDeveloper, developerEnabled } from '../src/developer/auth.js';
import { initializeDeveloperModels, DeveloperReport } from '../src/developer/models.js';
import { containsSensitive, reportKinds } from '../src/developer/routes.js';
import { writeEvent } from '../src/developer/telemetry.js';
import { hiddenField } from './developer-prompt.mjs';

const scalar = z.union([z.string().max(260).refine(value => !containsSensitive(value)), z.number().finite(), z.boolean()]);
const artifact = z.object({ kind: z.string().refine(value => reportKinds.has(value)), title: z.string().min(1).max(100).refine(value => !containsSensitive(value)),
  rows: z.array(z.object({ name: z.string().min(1).max(120).refine(value => !containsSensitive(value)), value: scalar, evidence: scalar.optional() }).strict()).min(1).max(150),
}).strict();

async function run() {
  const [command, file] = process.argv.slice(2);
  if (!['invite', 'provision', 'recover', 'import-report'].includes(command)) throw new Error('Use invite, provision, recover, or import-report <reviewed.json>.');
  if (!stdin.isTTY) throw new Error('Use an interactive local terminal under the infrastructure owner account.');
  const config = getConfig();
  if (!developerEnabled(config)) throw new Error('Enable the portal and configure its encryption key first.');
  const target = new URL(config.MONGODB_URI).pathname.slice(1);
  if (!target || !/^[a-zA-Z0-9_-]+$/.test(target)) throw new Error('Set an explicit database name in MONGODB_URI.');
  const input = createInterface({ input: stdin, output: stdout });
  let email;
  try {
    const confirm = await input.question(`Type ${command} ${target} to confirm this authorized change> `);
    if (confirm !== `${command} ${target}`) throw new Error('Confirmation did not match.');
    if (command !== 'import-report') email = await input.question('Authorized developer email> ');
  } finally { input.close(); }
  let password;
  let data;
  if (command === 'import-report') {
    if (!file || !file.toLowerCase().endsWith('.json')) throw new Error('Provide an approved JSON report.');
    const contents = await readFile(file, 'utf8');
    if (Buffer.byteLength(contents) > 90_000) throw new Error('The import exceeds the limit.');
    const parsed = artifact.safeParse(JSON.parse(contents));
    if (!parsed.success) throw new Error('Report schema or credential check failed.');
    data = parsed.data;
  } else if (command !== 'invite') {
    password = await hiddenField('Password');
    if (password !== await hiddenField('Repeat password')) throw new Error('Passwords did not match.');
  }
  await mongoose.connect(config.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  if (mongoose.connection.name !== target) throw new Error('Database target changed.');
  await initializeDeveloperModels();
  if (command === 'invite') {
    const { code, expiresAt } = await issueDeveloperInvite(config, email);
    await writeEvent('security', 'developer-invite-issued', 'info');
    console.log(`Copy this single-use code into Create account before ${expiresAt.toISOString()}.`);
    console.log(code);
    return;
  }
  if (command === 'import-report') {
    const id = `${data.kind}:${Date.now()}`;
    await DeveloperReport.create({ _id: id, ...data, expiresAt: new Date(Date.now() + 180 * 86_400_000) });
    await writeEvent('security', 'developer-report-imported', 'info');
    console.log(`Imported ${basename(file)} into ${data.kind}.`);
    return;
  }
  const enrollment = await provisionDeveloper(config, { email, password, recover: command === 'recover' });
  await writeEvent('security', command === 'recover' ? 'developer-recovered' : 'developer-provisioned', 'info');
  console.log('Enroll a time-based, six-digit authenticator with the seed shown below. Keep this local and private.');
  console.log(enrollment.secret);
}

try { await run(); }
catch (error) {
  const safeMessage = /^(?:Use |Enable |Set an |Type |Confirmation |Provide |The developer account already exists|The import |Report schema |Passwords |Database target |Recovery |Cancelled)/.test(error.message);
  console.error(safeMessage ? error.message : 'Developer operation failed. Check the target, local setup and account state.');
  process.exitCode = 1;
} finally { await mongoose.disconnect(); }
