// Hourly counters against spam, and the Turnstile check for posts from visitors.

import { fail, sha256, HOUR } from './util.mjs';

export const LIMITS = {
  anonymous_post: 3,
  post: 10,
  comment: 60,
  vote: 200,
  report: 30,
  upload: 40,
  anonymous_upload: 15,
};

// The visitor's IP address, hashed with a secret so the table never holds the address itself.
export async function visitorKey(env, request) {
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  return sha256(`${env.IP_SALT || 'neptune-feedback'}:${ip}`);
}

// Counts one more action for key in the current hour. Fails when it is over the limit.
export async function hit(env, action, key, at = Date.now()) {
  const limit = LIMITS[action];
  const hour = Math.floor(at / HOUR);
  const row = await env.DB.prepare(
    `INSERT INTO rate_counters(key, hour, count) VALUES (?, ?, 1)
     ON CONFLICT(key, hour) DO UPDATE SET count = count + 1 RETURNING count`).bind(`${action}:${key}`, hour).first();
  if (row.count > limit) fail(429, 'Too many in the last hour. Try again later', 'RATE_LIMIT');
}

export async function checkTurnstile(env, request, token) {
  if (!env.TURNSTILE_SECRET) return;
  if (!token) fail(400, 'Confirm you are not a bot', 'TURNSTILE');
  const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: String(token), remoteip: request.headers.get('cf-connecting-ip') || '' }),
  });
  const out = await r.json().catch(() => ({}));
  if (!out.success) fail(400, 'The bot check did not pass. Try it again', 'TURNSTILE');
}
