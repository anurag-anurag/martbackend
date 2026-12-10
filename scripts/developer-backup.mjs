import { createReadStream, createWriteStream } from 'node:fs';
import { open, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import console from 'node:console';
import { Buffer } from 'node:buffer';
import { createInterface } from 'node:readline/promises';
import { spawn } from 'node:child_process';
import { hiddenField } from './developer-prompt.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const databasePattern = /^[a-zA-Z0-9_-]{1,48}$/;
const slug = /^[a-f0-9]{64}$/i;
const tool = name => process.env.SGS_MONGODB_TOOLS_DIRECTORY ? join(resolve(process.env.SGS_MONGODB_TOOLS_DIRECTORY), name + (process.platform === 'win32' ? '.exe' : '')) : name;
const checksum = async file => {
  const hash = createHash('sha256');
  for await (const data of createReadStream(file)) hash.update(data);
  return hash.digest('hex');
};
const inside = (base, target) => { const path = relative(base, target); return !path || (!path.startsWith('..') && !isAbsolute(path)); };

async function secureDirectory(path) {
  if (!path) throw new Error('Specify a private backup directory outside the project.');
  const absolute = resolve(path);
  if (inside(resolve(root), absolute)) throw new Error('Select a backup directory outside the project.');
  await mkdir(absolute, { recursive: true, mode: 0o700 });
  const actual = await realpath(absolute);
  if (inside(await realpath(root), actual)) throw new Error('Select a backup directory outside the project.');
  return actual;
}

function waitForProcess(child) {
  return once(child, 'exit').then(([code]) => { if (code !== 0) throw new Error('MongoDB tool failed. Review the local tool configuration.'); });
}
export async function encrypt(input, output, key) {
  const iv = randomBytes(12);
  await writeFile(output, iv, { flag: 'wx', mode: 0o600 });
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  await pipeline(input, cipher, createWriteStream(output, { flags: 'a' }));
  const tail = await open(output, 'a');
  try { await tail.write(cipher.getAuthTag()); } finally { await tail.close(); }
}
export async function decrypted(file, key, output) {
  const { size } = await stat(file);
  if (size <= 28) throw new Error('Archive is incomplete.');
  const handle = await open(file, 'r');
  try {
    const iv = Buffer.alloc(12), tag = Buffer.alloc(16);
    await handle.read(iv, 0, 12, 0);
    await handle.read(tag, 0, 16, size - 16);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    await pipeline(handle.createReadStream({ start: 12, end: size - 17, autoClose: false }), decipher, output);
  } finally { await handle.close(); }
}
const sink = () => new Writable({ write(_chunk, _encoding, callback) { callback(); } });

export async function dumpEncrypted(toolConfig, database, file, key) {
  if (!databasePattern.test(database)) throw new Error('Invalid database name.');
  const child = spawn(tool('mongodump'), ['--config', resolve(toolConfig), '--db', database, '--archive', '--gzip'], { stdio: ['ignore', 'pipe', 'ignore'] });
  try { await Promise.all([waitForProcess(child), encrypt(child.stdout, file, key)]); } finally { if (child.exitCode === null) child.kill(); }
}

export async function restoreVerifiedArchive({ file, key, source, port, sandbox, dryRun }) {
  if (!databasePattern.test(source) || !/^sgs_restore_[a-f0-9]{16}$/.test(sandbox) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Supply a valid local sandbox target.');
  }
  await decrypted(file, key, sink());
  const child = spawn(tool('mongorestore'), ['--uri', `mongodb://127.0.0.1:${port}/?directConnection=true`, '--archive', '--gzip', '--stopOnError',
    '--nsInclude', source + '.*', '--nsFrom', source + '.*', '--nsTo', sandbox + '.*', ...(dryRun ? ['--dryRun'] : [])], { stdio: ['pipe', 'ignore', 'ignore'] });
  try { await Promise.all([waitForProcess(child), decrypted(file, key, child.stdin)]); } finally { if (child.exitCode === null) child.kill(); }
}

async function confirm(message) {
  if (!process.stdin.isTTY) throw new Error('Use an interactive authorized terminal.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { if (await rl.question(`Type ${message} to continue> `) !== message) throw new Error('Confirmation did not match.'); }
  finally { rl.close(); }
}

async function confirmDeveloper() {
  const [{ getConfig }, { authorizeDeveloperOperation }, { writeEvent }, { default: mongoose }] = await Promise.all([
    import('../src/config.js'), import('../src/developer/auth.js'), import('../src/developer/telemetry.js'), import('mongoose'),
  ]);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let email;
  try { email = await rl.question('Authorized developer email> '); } finally { rl.close(); }
  const password = await hiddenField('Developer password');
  const code = await hiddenField('Fresh authenticator code');
  const config = getConfig();
  await mongoose.connect(config.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  try {
    const allowed = await authorizeDeveloperOperation(config, { email, password, code });
    await writeEvent('security', allowed ? 'developer-recovery-authorized' : 'developer-recovery-rejected', allowed ? 'info' : 'warning');
    if (!allowed) throw new Error('Developer approval failed.');
  } finally { await mongoose.disconnect(); }
}

async function main() {
  const [action, target, location] = process.argv.slice(2);
  const raw = process.env.SGS_BACKUP_KEY;
  if (!slug.test(raw || '')) throw new Error('Set SGS_BACKUP_KEY to a separate 32-byte hexadecimal key in this local terminal.');
  const key = Buffer.from(raw, 'hex');
  if (action === 'dump' || action === 'seal-config') {
    const folder = await secureDirectory(location);
    const database = process.env.SGS_BACKUP_DATABASE;
    if (action === 'dump' && (!databasePattern.test(database || '') || !target)) throw new Error('Set SGS_BACKUP_DATABASE and provide a private MongoDB tools config file.');
    if (!target) throw new Error('Provide an explicit input file.');
    await confirm(action === 'dump' ? `backup ${database}` : 'encrypt configuration');
    const stamped = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomBytes(4).toString('hex');
    const filename = `${action === 'dump' ? 'sgs-mongo' : 'sgs-config'}-${stamped}.gcm`;
    const file = join(folder, filename);
    if (action === 'dump') await dumpEncrypted(target, database, file, key);
    else await encrypt(createReadStream(resolve(target)), file, key);
    await decrypted(file, key, sink());
    const { size } = await stat(file);
    const manifest = { kind: 'backups', title: 'Encrypted ' + (action === 'dump' ? 'MongoDB archive' : 'environment backup'), rows: [
      { name: 'File', value: filename }, { name: 'Format', value: action === 'dump' ? 'mongo-archive-gzip' : 'configuration' },
      ...(action === 'dump' ? [{ name: 'Database', value: database }] : []), { name: 'Bytes', value: size },
      { name: 'SHA-256', value: await checksum(file) }, { name: 'Encryption', value: 'AES-256-GCM, verified' },
      { name: 'Storage', value: 'Operator private directory' }, { name: 'Created UTC', value: new Date().toISOString() },
    ] };
    await writeFile(file + '.json', JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
    console.log('Verified archive and importable manifest created: ' + filename);
    return;
  }
  if (!['verify', 'dry-run', 'restore-sandbox', 'unseal-config'].includes(action) || !target) throw new Error('Use dump, seal-config, verify, dry-run, restore-sandbox, or unseal-config.');
  const folder = await secureDirectory(dirname(resolve(target)));
  const manifest = JSON.parse(await readFile(resolve(target), 'utf8'));
  const values = Object.fromEntries(manifest.rows.map(row => [row.name, row.value]));
  if (manifest.kind !== 'backups' || !/^sgs-(?:mongo|config)-[0-9TZ-]+[a-f0-9]{8}\.gcm$/.test(values.File) || values.File !== basename(values.File) || !slug.test(values['SHA-256'])) throw new Error('Invalid manifest.');
  const file = await realpath(join(folder, values.File));
  if (dirname(file) !== folder || (await stat(file)).size !== values.Bytes || await checksum(file) !== values['SHA-256']) throw new Error('Archive size or checksum did not match.');
  await decrypted(file, key, sink());
  if (action === 'verify') { console.log('Archive checksum and authenticated encryption verified.'); return; }
  if (action === 'unseal-config') {
    if (values.Format !== 'configuration') throw new Error('Choose an encrypted configuration archive.');
    const destination = await secureDirectory(location);
    await confirm('decrypt configuration');
    await decrypted(file, key, createWriteStream(join(destination, 'sgs-recovered.env'), { flags: 'wx', mode: 0o600 }));
    console.log('Recovered configuration into the private destination.');
    return;
  }
  if (values.Format !== 'mongo-archive-gzip' || !databasePattern.test(values.Database)) throw new Error('Choose a MongoDB archive.');
  const port = Number(location);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Supply an isolated local MongoDB port.');
  const sandbox = `sgs_restore_${randomBytes(8).toString('hex')}`;
  await confirm(action + ' on loopback');
  await confirmDeveloper();
  await restoreVerifiedArchive({ file, key, source: values.Database, port, sandbox, dryRun: action === 'dry-run' });
  console.log(`${action} completed for ${sandbox}.`);
  const record = { kind: 'restore', title: 'Sandbox recovery check', rows: [{ name: 'Operation', value: action }, { name: 'Target', value: sandbox },
    { name: 'Archive', value: values.File }, { name: 'Result', value: 'Completed' }, { name: 'Time UTC', value: new Date().toISOString() }] };
  await writeFile(join(folder, `${sandbox}.json`), JSON.stringify(record, null, 2), { flag: 'wx', mode: 0o600 });
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try { await main(); }
  catch (error) {
    console.error(/^(?:Set |Provide |Specify |Select |Use |Confirmation |MongoDB tool |Archive |Invalid manifest|Choose |Supply |Developer approval failed)/.test(error.message) ? error.message : 'Archive operation failed. Check permissions, tool availability and encryption key.');
    process.exitCode = 1;
  }
}
