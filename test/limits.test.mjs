// The free-plan savings: indexed lists, stored scores, batched push, file cleanup.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signIn, bugInput } from './helpers.mjs';
import { drainOutbox, PUSH_BATCH } from '../src/notify.mjs';
import { cleanup } from '../src/uploads.mjs';

let env;
beforeEach(() => { env = makeEnv(); });

test('one boot request gives the account and the settings', async () => {
  const { data } = await call(env, 'GET', '/api/boot');
  assert.equal(data.user, null);
  assert.ok(data.config.categories.length > 5);
});

test('every sort order of the list uses an index, not a full scan with a sort', () => {
  for (const order of ['p.rank_score DESC, p.last_activity_at DESC', 'p.created_at DESC', 'p.last_activity_at DESC']) {
    const plan = env.DB.sql.prepare(`EXPLAIN QUERY PLAN SELECT p.* FROM posts p WHERE p.visibility = 'public' AND p.hidden_at IS NULL ORDER BY ${order} LIMIT 31`).all();
    const text = plan.map(r => r.detail).join(' | ');
    assert.match(text, /USING INDEX posts_/, text);
    assert.doesNotMatch(text, /TEMP B-TREE/, text);
  }
});

test('the stored score follows votes, duplicates and deletion', async () => {
  const u = await signIn(env, 'Uma');
  const a = await signIn(env, 'Ann');
  const b = await signIn(env, 'Ben');
  const c = await signIn(env, 'Cora', 'contributor');
  const d = await signIn(env, 'Dev', 'developer');
  const orig = (await call(env, 'POST', '/api/posts', { as: u, body: bugInput() })).data.id;
  const dup = (await call(env, 'POST', '/api/posts', { as: u, body: bugInput({ title: 'Lyrics are late' }) })).data.id;
  await call(env, 'POST', `/api/posts/${orig}/vote`, { as: u, body: { value: 0 } }); // count from 0, without the author's own upvote
  await call(env, 'POST', `/api/posts/${dup}/vote`, { as: u, body: { value: 0 } }); // count from 0, without the author's own upvote
  const score = async id => (await call(env, 'GET', `/api/posts/${id}`)).data.post.score;
  await call(env, 'POST', `/api/posts/${dup}/vote`, { as: a, body: { value: 1 } });
  await call(env, 'POST', `/api/posts/${dup}/status`, { as: c, body: { status: 'duplicate', duplicate_of: orig } });
  assert.equal(await score(orig), 1);
  await call(env, 'POST', `/api/posts/${dup}/vote`, { as: b, body: { value: 1 } });
  assert.equal(await score(orig), 2, 'a vote on a duplicate counts for the original');
  await call(env, 'DELETE', '/api/me', { as: b });
  assert.equal(await score(orig), 1, 'a deleted account takes its vote away from the original too');
  await call(env, 'POST', `/api/posts/${dup}/status`, { as: c, body: { status: 'open' } });
  assert.equal(await score(orig), 0, 'no longer a duplicate, no longer counted');
  await call(env, 'POST', `/api/posts/${dup}/status`, { as: c, body: { status: 'duplicate', duplicate_of: orig } });
  await call(env, 'DELETE', `/api/posts/${dup}`, { as: d });
  assert.equal(await score(orig), 0);
});

test('closing a post records when, and reopening clears it', async () => {
  const u = await signIn(env, 'Uma');
  const c = await signIn(env, 'Cora', 'contributor');
  const id = (await call(env, 'POST', '/api/posts', { as: u, body: bugInput() })).data.id;
  const closedAt = () => env.DB.sql.prepare('SELECT closed_at FROM posts WHERE id = ?').get(id).closed_at;
  await call(env, 'POST', `/api/posts/${id}/status`, { as: c, body: { status: 'fixed' } });
  const first = closedAt();
  assert.ok(first);
  await call(env, 'POST', `/api/posts/${id}/status`, { as: c, body: { status: 'wont_fix' } });
  assert.equal(closedAt(), first, 'moving between closed statuses keeps the first date');
  await call(env, 'POST', `/api/posts/${id}/status`, { as: c, body: { status: 'open' } });
  assert.equal(closedAt(), null);
});

test('push messages go out a batch at a time', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  env.VAPID_PUBLIC_KEY = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
  env.VAPID_PRIVATE_KEY = (await crypto.subtle.exportKey('jwk', pair.privateKey)).d;
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const p256dh = Buffer.from(await crypto.subtle.exportKey('raw', ua.publicKey)).toString('base64url');
  const auth = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');

  const u = await signIn(env, 'Uma');
  const c = await signIn(env, 'Cora', 'contributor');
  const id = (await call(env, 'POST', '/api/posts', { as: u, body: bugInput() })).data.id;
  // 20 browsers follow the post (an anonymous author subscribes per post).
  for (let i = 0; i < 20; i++) {
    env.DB.sql.prepare('INSERT INTO push_subscriptions(endpoint, post_id, user_id, p256dh, auth, created_at) VALUES (?, ?, NULL, ?, ?, 0)')
      .run(`https://fcm.googleapis.com/fcm/send/${i}`, id, p256dh, auth);
  }
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async url => { sent.push(url); return new Response(null, { status: url.endsWith('/3') ? 410 : 201 }); };
  try {
    await call(env, 'POST', `/api/posts/${id}/status`, { as: c, body: { status: 'confirmed' } });
    assert.equal(sent.length, PUSH_BATCH, 'without SELF only the first batch goes out with the request');
    while (await drainOutbox(env)) { /* the cron's job */ }
    assert.equal(sent.length, 20);
    assert.equal(env.DB.sql.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n, 19, 'a gone browser is forgotten');
  } finally { globalThis.fetch = realFetch; }
});

test('files of long-closed posts are deleted only when retention is set', async () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  const img = (await call(env, 'PUT', '/api/uploads?name=a.png', { raw: PNG })).data.id;
  const c = await signIn(env, 'Cora', 'contributor');
  const id = (await call(env, 'POST', '/api/posts', { body: bugInput({ attachments: { media: [img] } }) })).data.id;
  await call(env, 'POST', `/api/posts/${id}/status`, { as: c, body: { status: 'fixed' } });
  env.DB.sql.prepare('UPDATE posts SET closed_at = ?').run(Date.now() - 200 * 86400000);
  await cleanup(env);
  assert.equal(env.FILES.store.size, 1, 'kept by default');
  env.ATTACHMENT_RETENTION_DAYS = '180';
  await cleanup(env);
  assert.equal(env.FILES.store.size, 0);
  assert.equal((await call(env, 'GET', `/api/posts/${id}`)).data.post.attachments.length, 0);
});
