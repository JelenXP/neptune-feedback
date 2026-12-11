// Developers only: people and roles, blocking, the site's configuration, the audit log.

import { fail, json, readJson, isId, now } from './util.mjs';
import * as policy from './policy.mjs';
import { audit } from './audit.mjs';
import { loadConfig } from './config.mjs';
import { CONFIG_KEYS } from '../public/js/shared/defaults.mjs';
import { usage } from './quota.mjs';

const guard = user => { if (!policy.canAdminister(user)) fail(403, 'Only developers can do this', 'FORBIDDEN'); };

export async function listUsers(ctx) {
  const { env, user, url } = ctx;
  guard(user);
  const q = (url.searchParams.get('q') || '').trim();
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const { results } = await env.DB.prepare(
    `SELECT u.id, u.name, u.avatar_url, u.role, u.role_source, u.blocked_at, u.created_at,
       (SELECT group_concat(provider || ':' || COALESCE(handle, ''), ' ') FROM identities i WHERE i.user_id = u.id) AS accounts,
       (SELECT COUNT(*) FROM posts p WHERE p.author_id = u.id) AS posts,
       (SELECT COUNT(*) FROM comments c WHERE c.user_id = u.id) AS comments
     FROM users u
     WHERE (? = '' OR u.name LIKE ? OR u.id IN (SELECT user_id FROM identities WHERE handle LIKE ?))
     ORDER BY CASE u.role WHEN 'developer' THEN 0 WHEN 'contributor' THEN 1 ELSE 2 END, u.created_at DESC LIMIT 100`)
    .bind(q, like, like).all();
  return json({ users: results });
}

export async function updateUser(ctx, id) {
  const { env, request, user } = ctx;
  guard(user);
  if (!isId(id)) fail(404, 'No such account', 'NOT_FOUND');
  if (id === user.id) fail(400, 'You cannot change your own role or block yourself', 'INVALID');
  const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
  if (!target) fail(404, 'No such account', 'NOT_FOUND');
  const input = await readJson(request);
  if (input.role !== undefined) {
    if (!['user', 'contributor', 'developer'].includes(input.role)) fail(400, 'Unknown role', 'INVALID');
    await env.DB.prepare("UPDATE users SET role = ?, role_source = 'manual', shown_role = NULL WHERE id = ?").bind(input.role, id).run();
    await audit(env, user, 'user.role', id, `${target.name}: ${target.role} → ${input.role}`);
  }
  if (input.blocked !== undefined) {
    await env.DB.prepare('UPDATE users SET blocked_at = ? WHERE id = ?').bind(input.blocked ? now() : null, id).run();
    await audit(env, user, input.blocked ? 'user.block' : 'user.unblock', id, target.name);
  }
  return json({ ok: true });
}

// Each key is a list (or for statuses and forms, lists by kind) of objects with an id and a label.
function checkConfig(key, value) {
  const list = (v, where) => {
    if (!Array.isArray(v) || !v.length) fail(400, `${where} needs at least one entry`, 'INVALID');
    const ids = new Set();
    for (const item of v) {
      if (!item || typeof item.id !== 'string' || !/^[a-z0-9_]{1,40}$/.test(item.id)) fail(400, `${where}: every entry needs an id of lowercase letters, digits and _`, 'INVALID');
      if (typeof item.label !== 'string' || !item.label.trim()) fail(400, `${where}: "${item.id}" needs a label`, 'INVALID');
      if (ids.has(item.id)) fail(400, `${where}: "${item.id}" is there twice`, 'INVALID');
      ids.add(item.id);
    }
  };
  if (key === 'categories' || key === 'platforms') list(value, key);
  else for (const kind of ['bug', 'suggestion']) {
    list(value?.[kind], `${key}.${kind}`);
    if (key === 'statuses' && value[kind][0].closed) fail(400, `${key}.${kind}: the first status must be an open one`, 'INVALID');
  }
}

export async function getConfig(ctx) {
  guard(ctx.user);
  return json({ config: await loadConfig(ctx.env) });
}

export async function putConfig(ctx, key) {
  const { env, request, user } = ctx;
  guard(user);
  if (!CONFIG_KEYS.includes(key)) fail(404, 'Unknown setting', 'NOT_FOUND');
  const { value, reset } = await readJson(request);
  if (reset) await env.DB.prepare('DELETE FROM config WHERE key = ?').bind(key).run();
  else {
    checkConfig(key, value);
    await env.DB.prepare('INSERT INTO config(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, JSON.stringify(value)).run();
  }
  await audit(env, user, reset ? 'config.reset' : 'config.save', key);
  return json({ ok: true });
}

// How much the site uses, against the free plan's 10 GB of file storage.
export async function stats(ctx) {
  guard(ctx.user);
  const [files, posts, users] = await Promise.all([
    ctx.env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM attachments').first(),
    ctx.env.DB.prepare('SELECT COUNT(*) AS n FROM posts').first(),
    ctx.env.DB.prepare('SELECT COUNT(*) AS n FROM users').first(),
  ]);
  return json({ files: files.n, bytes: files.bytes, posts: posts.n, users: users.n, retention_days: Number(ctx.env.ATTACHMENT_RETENTION_DAYS || 0), r2: await usage(ctx.env) });
}

export async function auditLog(ctx) {
  const { env, user } = ctx;
  guard(user);
  const { results } = await env.DB.prepare(
    `SELECT a.*, u.name FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.at DESC, a.id DESC LIMIT 200`).all();
  return json({ entries: results });
}
