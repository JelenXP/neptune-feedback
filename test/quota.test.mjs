import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, bugInput } from './helpers.mjs';
import { R2_CAPS, monthOf } from '../src/quota.mjs';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
let env;
beforeEach(() => { env = makeEnv(); });

test('uploads stop when storage is full, without touching R2', async () => {
  env.DB.sql.prepare("INSERT INTO attachments(id, r2_key, name, type, size, created_at) VALUES ('x', 'f/x', 'big.mp4', 'video/mp4', ?, 0)").run(R2_CAPS.bytes - 5);
  const res = await call(env, 'PUT', '/api/uploads?name=a.png', { raw: PNG });
  assert.equal(res.status, 507);
  assert.equal(env.FILES.store.size, 0);
});

test('uploads stop for the month at the write cap', async () => {
  env.DB.sql.prepare("INSERT INTO usage_month(key, month, count) VALUES ('r2_write', ?, ?)").run(monthOf(), R2_CAPS.write);
  assert.equal((await call(env, 'PUT', '/api/uploads?name=a.png', { raw: PNG })).status, 503);
  assert.equal(env.FILES.store.size, 0);
});

test('files stop for the month at the read cap, and every read is counted first', async () => {
  const id = (await call(env, 'PUT', '/api/uploads?name=a.png', { raw: PNG })).data.id;
  await call(env, 'POST', '/api/posts', { body: bugInput({ attachments: { media: [id] } }) });
  assert.equal((await call(env, 'GET', `/files/${id}`)).status, 200);
  const count = () => env.DB.sql.prepare("SELECT count FROM usage_month WHERE key = 'r2_read'").get().count;
  assert.equal(count(), 1);
  env.DB.sql.prepare("UPDATE usage_month SET count = ? WHERE key = 'r2_read'").run(R2_CAPS.read);
  assert.equal((await call(env, 'GET', `/files/${id}`)).status, 503);
  // A new month starts from zero.
  env.DB.sql.prepare("UPDATE usage_month SET month = '2000-01'").run();
  assert.equal((await call(env, 'GET', `/files/${id}`)).status, 200);
});
