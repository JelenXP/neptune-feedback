// Attachments: screenshots, recordings and log files, stored in R2.
//
// A file is uploaded first and attached when the post or comment is sent. The type is
// read from the file's first bytes, never from its name or what the browser claims.

import { fail, json, randomId, isId, now, HOUR } from './util.mjs';
import * as policy from './policy.mjs';
import { hit, visitorKey } from './limits.mjs';
import { useR2, checkStorage } from './quota.mjs';

export const MAX_BYTES = { image: 10 * 1024 * 1024, video: 25 * 1024 * 1024, log: 2 * 1024 * 1024 };
const COMMENT_FILES = 3;

const startsWith = (b, sig, at = 0) => sig.every((x, i) => b[at + i] === x);
const ascii = s => [...s].map(c => c.charCodeAt(0));

// Returns { kind, type } for a file we accept, or null.
export function sniff(bytes, name = '') {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: 'image', type: 'image/png' };
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { kind: 'image', type: 'image/jpeg' };
  if (startsWith(bytes, ascii('GIF8'))) return { kind: 'image', type: 'image/gif' };
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return { kind: 'image', type: 'image/webp' };
  if (startsWith(bytes, ascii('ftyp'), 4)) return { kind: 'video', type: 'video/mp4' };
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return { kind: 'video', type: 'video/webm' };
  if (/\.(txt|log)$/i.test(name)) {
    const head = bytes.subarray(0, 65536);
    if (head.includes(0)) return null;
    try { new TextDecoder('utf-8', { fatal: true }).decode(head.subarray(0, head.length - 4)); } catch { return null; }
    return { kind: 'log', type: 'text/plain; charset=utf-8' };
  }
  return null;
}

const cleanName = n => (String(n || 'file').replace(/[^\w.\- ]+/g, '_').slice(-80) || 'file');

export async function upload(ctx) {
  const { env, request, url, user } = ctx;
  if (policy.isBlocked(user)) fail(403, 'Your account is blocked from posting', 'BLOCKED');
  const length = Number(request.headers.get('content-length') || 0);
  if (length > MAX_BYTES.video) fail(413, 'Files can be at most 25 MB', 'TOO_LARGE');
  if (user) await hit(env, 'upload', user.id);
  else await hit(env, 'anonymous_upload', await visitorKey(env, request));
  const bytes = new Uint8Array(await request.arrayBuffer());
  const name = cleanName(url.searchParams.get('name'));
  const found = sniff(bytes, name);
  if (!found) fail(415, 'Use a PNG, JPEG, WebP or GIF image, an MP4 or WebM video, or a .txt or .log file', 'BAD_TYPE');
  if (bytes.length > MAX_BYTES[found.kind]) {
    fail(413, `${found.kind === 'image' ? 'Images' : found.kind === 'video' ? 'Videos' : 'Log files'} can be at most ${MAX_BYTES[found.kind] / 1048576} MB`, 'TOO_LARGE');
  }
  if (!bytes.length) fail(400, 'The file is empty', 'EMPTY');
  await checkStorage(env, bytes.length);
  await useR2(env, 'write');
  const id = randomId();
  const key = `f/${id}`;
  await env.FILES.put(key, bytes, { httpMetadata: { contentType: found.type } });
  await env.DB.prepare('INSERT INTO attachments(id, r2_key, name, type, size, uploader_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, key, name, found.type, bytes.length, user?.id || null, now()).run();
  return json({ id, name, type: found.type, kind: found.kind, size: bytes.length }, 201);
}

const kindOf = type => (type.startsWith('image/') ? 'image' : type.startsWith('video/') ? 'video' : 'log');

// Attaches uploaded files to a post ({ field: [ids] }) or a comment ({ comment: [ids] }).
// Returns the ids that could not be attached (unknown, already used, too old or the wrong type).
export async function attachFiles(env, config, postKind, byField, { postId, commentId = null, at = now() }) {
  const failed = [];
  const fields = Object.fromEntries((config.forms[postKind] || []).map(f => [f.id, f]));
  for (const [field, ids] of Object.entries(byField || {})) {
    const def = commentId ? { accept: ['image'], max: COMMENT_FILES } : fields[field];
    const accept = def?.type === 'log' ? ['log'] : def?.accept || [];
    for (const id of ids.slice(0, def?.max || 1)) {
      const row = isId(id) && await env.DB.prepare('SELECT * FROM attachments WHERE id = ?').bind(id).first();
      if (!row || row.post_id || row.comment_id || at - row.created_at > HOUR || !accept.includes(kindOf(row.type))) { failed.push(id); continue; }
      await env.DB.prepare('UPDATE attachments SET post_id = ?, comment_id = ?, field = ? WHERE id = ?')
        .bind(postId, commentId, commentId ? null : field, id).run();
    }
  }
  return failed;
}

export async function deleteFiles(env, keys) {
  for (let i = 0; i < keys.length; i += 1000) await env.FILES.delete(keys.slice(i, i + 1000));
}

export async function serveFile(ctx, id) {
  const { env, request, user } = ctx;
  if (!isId(id)) fail(404, 'This file does not exist', 'NOT_FOUND');
  const row = await env.DB.prepare('SELECT * FROM attachments WHERE id = ?').bind(id).first();
  if (!row) fail(404, 'This file does not exist', 'NOT_FOUND');
  const comment = row.comment_id ? await env.DB.prepare('SELECT * FROM comments WHERE id = ?').bind(row.comment_id).first() : null;
  const postId = row.post_id || comment?.post_id;
  const post = postId ? await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(postId).first() : null;
  if (!policy.canViewAttachment(user, row, post, comment)) fail(404, 'This file does not exist', 'NOT_FOUND');
  const range = request.headers.get('range');
  const isPublic = post && post.visibility === 'public' && !post.hidden_at && !(comment && comment.hidden_at);
  // Public files are kept in Cloudflare's cache, so repeat views do not read R2 again.
  // (The Cache API works on a custom domain; on workers.dev it does nothing.)
  const cache = isPublic && !range ? globalThis.caches?.default : null;
  const cacheKey = new Request(`${ctx.url.origin}/files/${id}`);
  const hitRes = cache && await cache.match(cacheKey);
  if (hitRes) return hitRes;
  await useR2(env, 'read');
  const obj = await env.FILES.get(row.r2_key, range ? { range: request.headers } : undefined);
  if (!obj) fail(404, 'This file does not exist', 'NOT_FOUND');
  const headers = new Headers({
    'content-type': row.type,
    'content-disposition': `${row.type.startsWith('text/') ? 'attachment' : 'inline'}; filename="${row.name}"`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; img-src 'self'; media-src 'self'; sandbox",
    'cache-control': isPublic ? 'public, max-age=86400' : 'private, max-age=3600',
    'accept-ranges': 'bytes',
  });
  if (range && obj.range) {
    const start = obj.range.offset ?? 0;
    const len = obj.range.length ?? row.size - start;
    headers.set('content-range', `bytes ${start}-${start + len - 1}/${row.size}`);
    headers.set('content-length', String(len));
    return new Response(obj.body, { status: 206, headers });
  }
  headers.set('content-length', String(row.size));
  const res = new Response(obj.body, { headers });
  if (cache) { const put = cache.put(cacheKey, res.clone()); ctx.waitUntil ? ctx.waitUntil(put) : await put; }
  return res;
}

// Hourly: files nobody attached, old counters, expired sessions and sign-in states.
export async function cleanup(env, at = now()) {
  const { results } = await env.DB.prepare(
    'SELECT id, r2_key FROM attachments WHERE post_id IS NULL AND comment_id IS NULL AND created_at < ? LIMIT 500').bind(at - 2 * HOUR).all();
  await deleteFiles(env, results.map(r => r.r2_key));
  // Optionally, files of posts closed long ago.
  const days = Number(env.ATTACHMENT_RETENTION_DAYS || 0);
  if (days > 0) {
    const { results: old } = await env.DB.prepare(
      `SELECT id, r2_key FROM attachments WHERE post_id IN (SELECT id FROM posts WHERE closed_at < ?1)
         OR comment_id IN (SELECT c.id FROM comments c JOIN posts p ON p.id = c.post_id WHERE p.closed_at < ?1) LIMIT 500`)
      .bind(at - days * 24 * HOUR).all();
    results.push(...old);
    await deleteFiles(env, old.map(r => r.r2_key));
  }
  await env.DB.batch([
    ...results.map(r => env.DB.prepare('DELETE FROM attachments WHERE id = ?').bind(r.id)),
    env.DB.prepare('DELETE FROM rate_counters WHERE hour < ?').bind(Math.floor(at / HOUR) - 2),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(at),
    env.DB.prepare('DELETE FROM oauth_states WHERE expires_at < ?').bind(at),
  ]);
  return results.length;
}
