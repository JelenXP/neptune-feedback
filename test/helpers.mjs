// A D1 and an R2 in memory, and a way to call the Worker like a browser on localhost.

import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { handle } from '../src/worker.mjs';

const clean = args => args.map(a => (a === undefined ? null : typeof a === 'boolean' ? Number(a) : a));
const plain = row => (row ? { ...row } : null);

export function d1() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const stmt = (query, args = []) => ({
    query, args,
    bind: (...a) => stmt(query, clean(a)),
    first: async col => { const r = plain(sql.prepare(query).get(...args)); return col ? r?.[col] ?? null : r; },
    all: async () => ({ results: sql.prepare(query).all(...args).map(plain) }),
    run: async () => { const r = sql.prepare(query).run(...args); return { meta: { changes: r.changes } }; },
  });
  return {
    sql,
    prepare: q => stmt(q),
    async batch(list) {
      sql.exec('BEGIN');
      try { const out = list.map(s => ({ results: sql.prepare(s.query).all(...s.args).map(plain) })); sql.exec('COMMIT'); return out; }
      catch (e) { sql.exec('ROLLBACK'); throw e; }
    },
  };
}

export function r2() {
  const store = new Map();
  return {
    store,
    async put(key, bytes) { store.set(key, new Uint8Array(bytes)); },
    async get(key) { const b = store.get(key); return b ? { body: b, range: null } : null; },
    async delete(keys) { for (const k of [].concat(keys)) store.delete(k); },
  };
}

export function makeEnv(extra = {}) {
  return { DB: d1(), FILES: r2(), DEV_LOGIN: '1', ...extra };
}

const ORIGIN = 'http://localhost:8787';

// Calls the Worker. `as` is a cookie from signIn.
export async function call(env, method, path, { body, as, raw, headers = {} } = {}) {
  const h = { origin: ORIGIN, 'x-requested-with': 'fetch', 'cf-connecting-ip': '203.0.113.7', ...headers };
  if (as) h.cookie = as;
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) { payload = JSON.stringify(body); h['content-type'] = 'application/json'; }
  // Like the platform, finish work handed to waitUntil before the next call.
  const pending = [];
  const res = await handle(new Request(ORIGIN + path, { method, headers: h, body: payload }), env, { waitUntil: p => pending.push(p) });
  await Promise.all(pending);
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}

export async function signIn(env, name, role = 'user') {
  const res = await call(env, 'GET', `/api/auth/dev?name=${encodeURIComponent(name)}&role=${role}`);
  return res.headers.get('set-cookie').split(';')[0];
}

export const bugInput = (over = {}) => ({
  kind: 'bug',
  title: 'Lyrics drift after seeking',
  category: 'lyrics',
  platforms: ['android'],
  fields: { description: 'Synced lyrics run late after I seek.', steps: '1. Play\n2. Seek', expected: 'Lyrics follow the song' },
  platform_details: { android: { device: 'Pixel 8', os_version: '15', app_version: 'v1.2.0' } },
  ...over,
});
