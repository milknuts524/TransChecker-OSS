import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const staffFile = process.env.TRANS_STAFF_FILE ?? new URL('./data/staff.json', import.meta.url);
export const offlineRecordingSeconds = 72 * 60 * 60;
export const sessionSeconds = 12 * 60 * 60;
export const digest = value => createHash('sha256').update(value).digest('hex');
export const secret = () => randomBytes(32).toString('base64url');
export const staffId = /^[a-zA-Z0-9_-]{1,40}$/;
export const staffRoles = ['field', 'hq'];
const hashPattern = /^[0-9a-f]{64}$/;
const trainingId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function canAccessTraining(account, training) {
  return Boolean(account && !account.disabled) && (account.trainings === undefined || account.trainings.includes(training));
}

export function readStaff(path = staffFile) {
  try {
    const entries = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(entries)) throw new Error('Invalid staff file');
    const accounts = new Map();
    for (const entry of entries) {
      if (typeof entry?.id !== 'string' || !staffId.test(entry.id)
        || !staffRoles.includes(entry.role) || typeof entry.hash !== 'string'
        || (entry.disabled !== undefined && typeof entry.disabled !== 'boolean')
        || !hashPattern.test(entry.hash) || accounts.has(entry.id)
        || (entry.trainings !== undefined && (!Array.isArray(entry.trainings)
          || !entry.trainings.every(id => typeof id === 'string' && trainingId.test(id))))) {
        throw new Error('Invalid staff account');
      }
      accounts.set(entry.id, entry);
    }
    return accounts;
  } catch (error) {
    if (error.code === 'ENOENT') return new Map();
    throw Object.assign(new Error('担当者設定ファイルを確認してください'), { status: 503 });
  }
}

export function checkSecret(value, hash) {
  return typeof value === 'string' && value.length <= 128 &&
    timingSafeEqual(Buffer.from(digest(value), 'hex'), Buffer.from(hash ?? '0'.repeat(64), 'hex'));
}
