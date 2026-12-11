// Comments, reports and the bell.

import { fail, json, readJson, randomId, isId, now } from './util.mjs';
import * as policy from './policy.mjs';
import { loadPost } from './posts.mjs';
import { loadConfig } from './config.mjs';
import { hit } from './limits.mjs';
import { notify, follow } from './notify.mjs';
import { attachFiles, deleteFiles } from './uploads.mjs';
import { audit } from './audit.mjs';
import { COMMENT_MAX } from '../public/js/shared/validate.mjs';

async function loadComment(env, id) {
  if (!isId(id)) fail(404, 'This comment does not exist', 'NOT_FOUND');
  const c = await env.DB.prepare('SELECT * FROM comments WHERE id = ?').bind(id).first();
  if (!c) fail(404, 'This comment does not exist', 'NOT_FOUND');
  return c;
}

export async function listComments(ctx, postId) {
  const { env, user } = ctx;
  const post = await loadPost(env, postId);
  if (!policy.canViewPost(user, post)) fail(404, 'This post does not exist', 'NOT_FOUND');
  const [{ results: rows }, { results: files }] = await Promise.all([
    env.DB.prepare(`SELECT c.*, u.name, u.avatar_url, COALESCE(u.shown_role, u.role) AS role FROM comments c LEFT JOIN users u ON u.id = c.user_id
      WHERE c.post_id = ? ORDER BY c.pinned DESC, c.created_at`).bind(postId).all(),
    env.DB.prepare(`SELECT id, comment_id, name, type, size FROM attachments
      WHERE comment_id IN (SELECT id FROM comments WHERE post_id = ?)`).bind(postId).all(),
  ]);
  const comments = rows.filter(c => policy.canViewComment(user, c)).map(c => ({
    id: c.id, body: c.body, pinned: !!c.pinned, hidden: !!c.hidden_at, created_at: c.created_at, edited_at: c.edited_at,
    author: c.user_id ? { id: c.user_id, name: c.name, avatar_url: c.avatar_url, role: c.role } : null,
    is_post_author: !!c.user_id && c.user_id === post.author_id,
    attachments: files.filter(f => f.comment_id === c.id).map(({ comment_id, ...f }) => f),
    can: { edit: policy.canEditComment(user, c), delete: policy.canDeleteComment(user, c), moderate: policy.canModerate(user) },
  }));
  return json({ comments });
}

const checkBody = body => {
  const b = typeof body === 'string' ? body.trim() : '';
  if (!b) fail(400, 'Write something first', 'INVALID');
  if (b.length > COMMENT_MAX) fail(400, `Keep it under ${COMMENT_MAX.toLocaleString('en')} characters`, 'INVALID');
  return b;
};

export async function addComment(ctx, postId) {
  const { env, request, user } = ctx;
  if (!user) fail(401, 'Sign in to comment', 'SIGN_IN');
  const post = await loadPost(env, postId);
  if (!policy.canComment(user, post)) fail(403, policy.isBlocked(user) ? 'Your account is blocked from commenting' : 'You cannot comment here', 'FORBIDDEN');
  const input = await readJson(request);
  const body = checkBody(input.body);
  await hit(env, 'comment', user.id);
  const id = randomId();
  const at = now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO comments(id, post_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, postId, user.id, body, at),
    env.DB.prepare('UPDATE posts SET comment_count = comment_count + 1, last_activity_at = ? WHERE id = ?').bind(at, postId),
  ]);
  const ids = Array.isArray(input.attachments) ? input.attachments.filter(x => typeof x === 'string') : [];
  const failed = ids.length ? await attachFiles(env, await loadConfig(env), post.kind, { comment: ids }, { postId: null, commentId: id, at }) : [];
  await follow(env, postId, user.id);
  await notify(ctx, post, 'comment', `${user.name}: ${body.replace(/\s+/g, ' ').slice(0, 140)}`, user.id);
  return json({ id, failed_attachments: failed }, 201);
}

export async function editComment(ctx, id) {
  const { env, request, user } = ctx;
  const c = await loadComment(env, id);
  if (!policy.canEditComment(user, c)) fail(403, 'You can edit your comment for 24 hours', 'FORBIDDEN');
  const body = checkBody((await readJson(request)).body);
  const at = now();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO edits(target_type, target_id, before, editor_id, at) VALUES ('comment', ?, ?, ?, ?)").bind(id, JSON.stringify({ body: c.body }), user.id, at),
    env.DB.prepare('UPDATE comments SET body = ?, edited_at = ? WHERE id = ?').bind(body, at, id),
  ]);
  return json({ ok: true });
}

export async function deleteComment(ctx, id) {
  const { env, user } = ctx;
  const c = await loadComment(env, id);
  if (!policy.canDeleteComment(user, c)) fail(403, 'You cannot delete this comment', 'FORBIDDEN');
  const { results } = await env.DB.prepare('SELECT r2_key FROM attachments WHERE comment_id = ?').bind(id).all();
  await deleteFiles(env, results.map(r => r.r2_key));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM attachments WHERE comment_id = ?').bind(id),
    env.DB.prepare("DELETE FROM reports WHERE target_type = 'comment' AND target_id = ?").bind(id),
    env.DB.prepare('DELETE FROM comments WHERE id = ?').bind(id),
    env.DB.prepare('UPDATE posts SET comment_count = MAX(comment_count - 1, 0) WHERE id = ?').bind(c.post_id),
  ]);
  if (c.user_id !== user.id) await audit(env, user, 'comment.delete', id, c.body.slice(0, 200));
  return json({ ok: true });
}

// Pin or hide: contributors.
export async function moderateComment(ctx, id) {
  const { env, request, user } = ctx;
  if (!policy.canModerate(user)) fail(403, 'Only contributors pin or hide comments', 'FORBIDDEN');
  const c = await loadComment(env, id);
  const input = await readJson(request);
  if (input.pinned !== undefined) await env.DB.prepare('UPDATE comments SET pinned = ? WHERE id = ?').bind(input.pinned ? 1 : 0, id).run();
  if (input.hidden !== undefined) {
    await env.DB.prepare('UPDATE comments SET hidden_at = ? WHERE id = ?').bind(input.hidden ? now() : null, id).run();
    await audit(env, user, input.hidden ? 'comment.hide' : 'comment.unhide', id, c.body.slice(0, 200));
  }
  return json({ ok: true });
}

export async function report(ctx) {
  const { env, request, user } = ctx;
  if (!policy.canWrite(user)) fail(401, 'Sign in to report', 'SIGN_IN');
  const { target_type: type, target_id: targetId, reason } = await readJson(request);
  const r = typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
  if (!r) fail(400, 'Say what is wrong with it', 'INVALID');
  let postId;
  if (type === 'post') postId = (await loadPost(env, targetId)).id;
  else if (type === 'comment') postId = (await loadComment(env, targetId)).post_id;
  else fail(400, 'Report a post or a comment', 'INVALID');
  await hit(env, 'report', user.id);
  await env.DB.prepare('INSERT INTO reports(id, target_type, target_id, post_id, reason, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(randomId(), type, targetId, postId, r, user.id, now()).run();
  return json({ ok: true }, 201);
}

export async function resolveReport(ctx, id) {
  const { env, user } = ctx;
  if (!policy.canModerate(user)) fail(403, 'Only contributors handle reports', 'FORBIDDEN');
  await env.DB.prepare('UPDATE reports SET resolved_by = ?, resolved_at = ? WHERE id = ?').bind(user.id, now(), id).run();
  return json({ ok: true });
}

export async function notifications(ctx) {
  const { env, user } = ctx;
  if (!user) fail(401, 'Sign in first', 'SIGN_IN');
  const { results } = await env.DB.prepare(
    `SELECT n.id, n.post_id, n.kind, n.text, n.read_at, n.at, p.title FROM notifications n JOIN posts p ON p.id = n.post_id
     WHERE n.user_id = ? ORDER BY n.at DESC LIMIT 40`).bind(user.id).all();
  return json({ notifications: results });
}

export async function readNotifications(ctx) {
  const { env, user } = ctx;
  if (!user) fail(401, 'Sign in first', 'SIGN_IN');
  await env.DB.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').bind(now(), user.id).run();
  return json({ ok: true });
}
