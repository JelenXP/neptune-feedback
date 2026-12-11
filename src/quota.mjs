// Hard caps that keep R2 inside Cloudflare's free plan, so it can never cost money.
//
// Free each month: 10 GB stored, 1 million writes (class A), 10 million reads (class B).
// Every file goes through this Worker, so the Worker can count. Each operation is counted
// in D1 *before* it happens, and refused once the cap is reached; deleting is free.

import { fail } from './util.mjs';

export const R2_CAPS = {
  bytes: 9 * 1024 ** 3,      // of 10 GB
  write: 900_000,           // of 1,000,000 class A
  read: 9_000_000,          // of 10,000,000 class B
};

export const monthOf = (at = Date.now()) => new Date(at).toISOString().slice(0, 7);

// Counts one R2 operation ('write' or 'read'). Fails when this month's cap is used up.
export async function useR2(env, op, at = Date.now()) {
  const row = await env.DB.prepare(
    `INSERT INTO usage_month(key, month, count) VALUES (?, ?, 1)
     ON CONFLICT(key, month) DO UPDATE SET count = count + 1 RETURNING count`).bind(`r2_${op}`, monthOf(at)).first();
  if (!row || row.count > R2_CAPS[op]) {
    fail(503, op === 'write'
      ? 'Uploads are paused until next month to stay within the free plan'
      : 'Files are paused until next month to stay within the free plan', 'QUOTA');
  }
}

export async function checkStorage(env, adding) {
  const row = await env.DB.prepare('SELECT COALESCE(SUM(size), 0) AS bytes FROM attachments').first();
  if (row.bytes + adding > R2_CAPS.bytes) fail(507, 'The site is out of file storage. Post without files, or link to them instead', 'QUOTA');
}

export async function usage(env, at = Date.now()) {
  const { results } = await env.DB.prepare('SELECT key, count FROM usage_month WHERE month = ?').bind(monthOf(at)).all();
  const get = k => results.find(r => r.key === k)?.count || 0;
  return { month: monthOf(at), writes: get('r2_write'), reads: get('r2_read'), caps: R2_CAPS };
}
