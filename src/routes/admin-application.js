import { Router } from 'express';
import mongoose from 'mongoose';
import { pipeline } from 'node:stream/promises';
import { STAFF, allow } from '../auth.js';
import { audit } from '../db.js';
import { recordEvent } from '../developer/telemetry.js';
import { limit } from '../middlewares/http.js';

export const ADMIN_APK_NAME = 'Surya-Store-Admin.apk';
export const ADMIN_RELEASE_BUCKET = 'privateAdminReleases';

export function mountAdminApplication(router, developer = false) {
  router.use('/release', limit(60_000, 24, 'Try again shortly.'));
  async function currentRelease() {
    const db = mongoose.connection.db;
    const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: ADMIN_RELEASE_BUCKET });
    const file = await bucket.find({ filename: ADMIN_APK_NAME }, { sort: { 'metadata.versionCode': -1 }, limit: 1 }).next();
    const release = file?.metadata;
    if (!release || !Number.isSafeInteger(release.versionCode) || release.versionCode < 1 ||
        !/^[a-f0-9]{64}$/.test(release.sha256) || file.length < 1 || release.fileSizeBytes !== file.length) return null;
    return { bucket, file, release };
  }
  router.get('/release', async (_req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const current = await currentRelease();
    if (!current) return res.json({ status: 'not-published' });
    const { versionName, versionCode, releaseDate, minimumSdk, sha256, notes } = current.release;
    res.json({ status: 'ready', versionName, versionCode, releaseDate, minimumSdk, sha256, notes,
      fileSizeBytes: current.file.length });
  });
  router.get('/release/apk', limit(15 * 60000, 8, 'Too many APK downloads. Try again later.'), async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const current = await currentRelease();
    if (!current) return res.status(404).json({ message: 'Admin APK is not published.' });
    if (req.method !== 'HEAD') {
      if (developer) recordEvent('security', 'admin-apk-download', 'info', res.get('X-Request-Id'));
      else await audit(req.user.id, 'download', 'admin-app-release', String(current.file._id), { versionCode: current.release.versionCode });
    }
    res.set({ 'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': String(current.file.length), 'Content-Disposition': `attachment; filename="${ADMIN_APK_NAME}"` });
    if (req.method === 'HEAD') return res.end();
    await pipeline(current.bucket.openDownloadStream(current.file._id), res);
  });
  return router;
}

export function adminApplicationRoutes() {
  return mountAdminApplication(Router().use(allow(...STAFF)));
}
