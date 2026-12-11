// Telling people that something happened on a post they follow: a row for the bell,
// and a push message to each browser that asked for one.
//
// Push messages go through an outbox in D1 and are sent a few per request: on the free
// plan one request may make 50 outgoing requests and use 10 ms of CPU, and encrypting
// a message for each browser costs both. When more are waiting, the Worker calls itself
// (the SELF binding) for the next batch; the hourly cron picks up anything left.

import { sendPush, vapidHeader } from './push.mjs';
import { now } from './util.mjs';

export const PUSH_BATCH = 8;

export async function follow(env, postId, userId) {
  if (!userId) return;
  await env.DB.prepare('INSERT OR IGNORE INTO follows(post_id, user_id) VALUES (?, ?)').bind(postId, userId).run();
}

// kind: comment, status, published, pr. text: one line, shown in the bell and the push.
export async function notify(ctx, post, kind, text, actorId = null) {
  const { env } = ctx;
  const { results: followers } = await env.DB.prepare(
    'SELECT user_id FROM follows WHERE post_id = ? AND muted = 0 AND user_id IS NOT ?').bind(post.id, actorId).all();
  const at = now();
  if (followers.length) {
    await env.DB.batch(followers.map(f => env.DB.prepare(
      'INSERT INTO notifications(user_id, post_id, kind, text, at) VALUES (?, ?, ?, ?, ?)').bind(f.user_id, post.id, kind, text, at)));
  }
  // Browsers: those of followers, and those an anonymous author subscribed for this post.
  const { results: subs } = await env.DB.prepare(
    `SELECT DISTINCT endpoint, p256dh, auth FROM push_subscriptions WHERE post_id = ?
     OR (post_id IS NULL AND user_id IN (SELECT user_id FROM follows WHERE post_id = ? AND muted = 0 AND user_id IS NOT ?))`)
    .bind(post.id, post.id, actorId).all();
  if (!subs.length || !env.VAPID_PRIVATE_KEY) return;
  const message = JSON.stringify({ title: post.title.slice(0, 80), body: text, url: `/p/${post.id}` });
  await env.DB.batch(subs.map(s => env.DB.prepare('INSERT INTO push_outbox(endpoint, p256dh, auth, message, at) VALUES (?, ?, ?, ?, ?)')
    .bind(s.endpoint, s.p256dh, s.auth, message, at)));
  const send = kickOutbox(env);
  ctx.waitUntil ? ctx.waitUntil(send) : await send;
}

// Starts sending: in a separate request through SELF when there is one, else right here.
async function kickOutbox(env) {
  try {
    if (env.SELF?.drain) return await env.SELF.drain();
  } catch (e) { console.warn('push drain call failed', e.message); }
  return drainOutbox(env, { chain: false });
}

// Sends one batch, then hands the rest to a new request.
export async function drainOutbox(env, { chain = true } = {}) {
  const { results } = await env.DB.prepare(
    'DELETE FROM push_outbox WHERE id IN (SELECT id FROM push_outbox ORDER BY id LIMIT ?) RETURNING *').bind(PUSH_BATCH).all();
  if (!results.length) return 0;
  const subject = env.SITE_URL || 'https://github.com/justshivv/Opentune';
  const vapid = new Map();   // one signed token per push service in a batch
  await Promise.all(results.map(async row => {
    try {
      const aud = new URL(row.endpoint).origin;
      if (!vapid.has(aud)) vapid.set(aud, vapidHeader(row.endpoint, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY, subject));
      const result = await sendPush(env, row, JSON.parse(row.message), await vapid.get(aud));
      if (result === 'gone') await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(row.endpoint).run();
    } catch (e) { console.warn('push error', e.message); }
  }));
  const more = await env.DB.prepare('SELECT 1 AS x FROM push_outbox LIMIT 1').first();
  if (more && chain && env.SELF?.drain) {
    try { await env.SELF.drain(); } catch (e) { console.warn('push chain stopped; the cron sends the rest', e.message); }
  }
  return results.length;
}
