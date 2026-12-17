import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { createHash } from 'node:crypto';
import { setServers } from 'node:dns';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { pipeline } from 'node:stream/promises';
import mongoose from 'mongoose';
import { ADMIN_APK_NAME, ADMIN_RELEASE_BUCKET } from '../src/routes/admin-application.js';
import { getConfig } from '../src/config/environment.js';

const [, , fileArg, ...notes] = process.argv;
if (!fileArg || !process.env.JAVA_HOME || !process.env.ANDROID_HOME || !process.env.MONGODB_URI) {
  throw new Error('Provide the signed Admin APK path and configure JAVA_HOME, ANDROID_HOME and MONGODB_URI.');
}
const file = resolve(fileArg);
const buildTools = resolve(process.env.ANDROID_HOME, 'build-tools', '34.0.0');
const suffix = process.platform === 'win32' ? '.exe' : '';
const packageInfo = execFileSync(resolve(buildTools, 'aapt' + suffix), ['dump', 'badging', file], { encoding: 'utf8' });
const manifest = packageInfo.match(/^package: name='com\.anuragcodes\.suryastore\.admin' versionCode='(\d+)' versionName='(\d+\.\d+\.\d+)'/m);
const minimumSdk = Number(packageInfo.match(/^sdkVersion:'(\d+)'/m)?.[1]);
if (!manifest || !minimumSdk) throw new Error('Expected an APK for com.anuragcodes.suryastore.admin.');
const signature = execFileSync(resolve(process.env.JAVA_HOME,'bin','java'+suffix), ['-jar',resolve(buildTools,'lib','apksigner.jar'),'verify','--print-certs',file], { encoding: 'utf8' });
const fingerprint = signature.match(/certificate SHA-256 digest: ([0-9a-f]{64})/i)?.[1]?.toLowerCase();
const pin = process.env.ADMIN_APK_SIGNER_SHA256?.toLowerCase();
if (!pin || fingerprint !== pin || /CN=Android Debug\b/i.test(signature)) throw new Error('Admin APK signer does not match ADMIN_APK_SIGNER_SHA256.');
const size = await stat(file);
if (!size.isFile() || size.size < 1 || size.size > 25 * 1024 ** 2) throw new Error('Invalid APK size.');
const hash = createHash('sha256');
for await (const bytes of createReadStream(file)) hash.update(bytes);
const release = { versionCode: Number(manifest[1]), versionName: manifest[2], minimumSdk, sha256: hash.digest('hex'),
  releaseDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()),
  fileSizeBytes: size.size, notes: notes.map(note => note.trim().slice(0, 240)).filter(Boolean).slice(0, 12) };
if (!Number.isSafeInteger(release.versionCode) || release.versionCode < 1) throw new Error('Invalid version code.');

const config = getConfig();
if (config.MONGODB_DNS_SERVERS.length) setServers(config.MONGODB_DNS_SERVERS);
await mongoose.connect(config.MONGODB_URI, { autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 12000 });
try {
  const db = mongoose.connection.db;
  const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: ADMIN_RELEASE_BUCKET });
  const files = db.collection(`${ADMIN_RELEASE_BUCKET}.files`);
  await files.createIndex({ filename: 1, 'metadata.versionCode': 1 }, { unique: true });
  const previous = await files.findOne({ filename: ADMIN_APK_NAME }, { sort: { 'metadata.versionCode': -1 } });
  if (previous?.metadata.versionCode >= release.versionCode) {
    if (previous.metadata.versionCode === release.versionCode && previous.metadata.sha256 === release.sha256) {
      console.log('This signed Admin release is already published.');
    } else throw new Error('Publish an increased Admin version code.');
  } else {
    const stats = await db.command({ dbStats: 1 });
    const limit = 512 * 1024 ** 2;
    if (stats.storageSize + stats.indexSize + size.size * 2 >= limit) throw new Error('Insufficient headroom under the free database storage limit.');
    const upload = bucket.openUploadStream(ADMIN_APK_NAME, { metadata: release });
    try { await pipeline(createReadStream(file), upload); }
    catch (error) { await bucket.delete(upload.id).catch(() => {}); throw error; }
    console.log(`Published private Admin Android v${release.versionName} (${release.fileSizeBytes} bytes). SHA-256 ${release.sha256}`);
  }
} finally { await mongoose.disconnect(); }
