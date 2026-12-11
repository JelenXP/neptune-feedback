// Posts: listing, the form, the detail page and everything contributors do to a post.

import { fail, json, readJson, randomId, isId, now, safeJson } from './util.mjs';
import * as policy from './policy.mjs';
import { loadConfig } from './config.mjs';
import { validatePost, searchBody, statusOf, statusesFor, openStatusIds, VERSION_RE, TITLE_MIN, TITLE_MAX } from '../public/js/shared/validate.mjs';
import { hit, visitorKey, checkTurnstile } from './limits.mjs';
import { notify, follow } from './notify.mjs';
import { publicUser } from './auth.mjs';
import { audit } from './audit.mjs';
import { deleteFiles, attachFiles } from './uploads.mjs';

const PAGE = 30;
const PR_RE = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)\/?$/;

export async function loadPost(env, id) {
  if (!isId(id)) fail(404, 'This post does not exist', 'NOT_FOUND');
  const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
  if (!post) fail(404, 'This post does not exist', 'NOT_FOUND');
  return post;
}

async function viewablePost(ctx, id) {
  const post = await loadPost(ctx.env, id);
  if (!policy.canViewPost(ctx.user, post)) fail(404, 'This post does not exist', 'NOT_FOUND');
  return post;
}

// Words too common to say whether two posts are about the same thing.
const STOP = new Set(('a an and are as at be but by can cannot do does dont for from has have how i if in into is it its me my no not '
  + 'of on or so that the then there this to too up was when where which while why will with you your app neptune').split(' '));

// Words for FTS5, each quoted so nothing typed can act as query syntax.
export function ftsQuery(q, joiner = ' ') {
  const words = [...new Set((String(q || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter(w => w.length > 1 && !STOP.has(w)))].slice(0, 8);
  return words.length ? words.map(w => `"${w}"*`).join(joiner) : null;
}

// rank_score is the post's score plus its duplicates' scores, kept up to date on every vote
// and duplicate change, so sorting by it can use an index instead of reading every post.
async function addToRank(env, postId, delta) {
  if (postId && delta) await env.DB.prepare('UPDATE posts SET rank_score = rank_score + ? WHERE id = ?').bind(delta, postId).run();
}

function listItem(row, config) {
  return {
    id: row.id, kind: row.kind, title: row.title, category: row.category, category_other: row.category_other,
    platforms: safeJson(row.platforms, []), visibility: row.visibility, hidden: !!row.hidden_at,
    status: row.status, fixed_in: row.fixed_in, score: row.rank_score, my_vote: row.my_vote || 0,
    comment_count: row.comment_count, created_at: row.created_at, last_activity_at: row.last_activity_at,
    author: row.author_id ? { name: row.author_name, avatar_url: row.author_avatar, role: row.author_role } : null,
  };
}

export async function listPosts(ctx) {
  const { env, url, user } = ctx;
  const config = await loadConfig(env);
  const p = url.searchParams;
  const where = [];
  const args = [];
  const scope = p.get('scope') || 'public';
  if (scope === 'public') where.push("p.visibility = 'public' AND p.hidden_at IS NULL");
  else if (scope === 'unlisted' && policy.canListUnlisted(user)) where.push("p.visibility = 'unlisted' AND p.hidden_at IS NULL");
  else if (scope === 'hidden' && policy.canListUnlisted(user)) where.push('p.hidden_at IS NOT NULL');
  else if (scope === 'mine' && user) { where.push('p.author_id = ?'); args.push(user.id); }
  else fail(403, 'You cannot see this list', 'FORBIDDEN');

  const kind = p.get('kind');
  if (kind === 'bug' || kind === 'suggestion') { where.push('p.kind = ?'); args.push(kind); }
  const status = p.get('status');
  if (status) { where.push('p.status = ?'); args.push(status); }
  else if (p.get('closed') !== '1' && scope === 'public') {
    const parts = ['bug', 'suggestion'].map(k => {
      const ids = openStatusIds(config, k);
      args.push(k, ...ids);
      return `(p.kind = ? AND p.status IN (${ids.map(() => '?').join(',') || "''"}))`;
    });
    where.push(`(${parts.join(' OR ')})`);
  }
  const category = p.get('category');
  if (category) { where.push('p.category = ?'); args.push(category); }
  const platform = p.get('platform');
  if (platform) { where.push('EXISTS (SELECT 1 FROM json_each(p.platforms) WHERE value = ?)'); args.push(platform); }
  const fts = ftsQuery(p.get('q'));
  if (fts) { where.push('p.id IN (SELECT id FROM posts_fts WHERE posts_fts MATCH ?)'); args.push(fts); }

  const order = { new: 'p.created_at DESC', updated: 'p.last_activity_at DESC' }[p.get('sort')] || 'p.rank_score DESC, p.last_activity_at DESC';
  const offset = Math.max(0, Math.min(10_000, parseInt(p.get('cursor') || '0', 10) || 0));
  const { results } = await env.DB.prepare(
    `SELECT p.*, u.name AS author_name, u.avatar_url AS author_avatar, COALESCE(u.shown_role, u.role) AS author_role,
       (SELECT value FROM votes v WHERE v.post_id = p.id AND v.user_id = ?) AS my_vote
     FROM posts p LEFT JOIN users u ON u.id = p.author_id
     WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .bind(user?.id || null, ...args, PAGE + 1, offset).all();
  return json({
    posts: results.slice(0, PAGE).map(r => listItem(r, config)),
    next: results.length > PAGE ? String(offset + PAGE) : null,
  });
}

export async function similarPosts(ctx) {
  const { env, url } = ctx;
  const q = ftsQuery(url.searchParams.get('q'), ' OR ');
  if (!q) return json({ posts: [] });
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.kind, p.title, p.status FROM posts_fts f JOIN posts p ON p.id = f.id
     WHERE posts_fts MATCH ? AND p.visibility = 'public' AND p.hidden_at IS NULL ORDER BY f.rank LIMIT 5`).bind(q).all();
  return json({ posts: results });
}

export async function createPost(ctx) {
  const { env, request, user } = ctx;
  if (policy.isBlocked(user)) fail(403, 'Your account is blocked from posting', 'BLOCKED');
  const input = await readJson(request);
  const config = await loadConfig(env);
  const checked = validatePost(config, input, { signedIn: !!user });
  if (checked.errors) return json({ error: 'Some fields need a fix', code: 'INVALID', fields: checked.errors }, 400);
  const v = checked.value;

  if (user) await hit(env, 'post', user.id);
  else {
    await hit(env, 'anonymous_post', await visitorKey(env, request));
    await checkTurnstile(env, request, input.turnstile);
  }

  const id = randomId();
  const at = now();
  const status = statusesFor(config, v.kind)[0]?.id || 'open';
  // As on Reddit, a signed-in author starts with their own upvote (they can take it back).
  // Anonymous posts start at 0, since only accounts can vote.
  const own = user ? 1 : 0;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO posts(id, kind, title, category, category_other, platforms, fields, visibility, status, author_id, created_at, last_activity_at, score, rank_score)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, v.kind, v.title, v.category, v.category_other, JSON.stringify(v.platforms), JSON.stringify(v.fields), v.visibility, status, user?.id || null, at, at, own, own),
    env.DB.prepare('INSERT INTO posts_fts(id, title, body) VALUES (?, ?, ?)').bind(id, v.title, searchBody(config, v.kind, v.fields)),
    ...(user ? [env.DB.prepare('INSERT INTO votes(post_id, user_id, value) VALUES (?, ?, 1)').bind(id, user.id)] : []),
  ]);
  const failed = await attachFiles(env, config, v.kind, v.attachments, { postId: id, at });
  await follow(env, id, user?.id);
  return json({ id, visibility: v.visibility, failed_attachments: failed }, 201);
}

const PR_FRESH_MS = 10 * 60_000;

// A pull request's state, read from GitHub at most every 10 minutes and kept in D1.
async function prState(env, row) {
  const m = PR_RE.exec(row.url);
  const out = { url: row.url, repo: `${m[1]}/${m[2]}`, number: Number(m[3]), state: row.state, title: row.title };
  if (row.checked_at && now() - row.checked_at < PR_FRESH_MS) return out;
  try {
    const live = await fetch(`https://api.github.com/repos/${m[1]}/${m[2]}/pulls/${m[3]}`, {
      headers: { 'user-agent': 'neptune-feedback', accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(2500),
    });
    if (live.ok) {
      const pr = await live.json();
      out.state = pr.merged_at ? 'merged' : pr.state;
      out.title = String(pr.title || '').slice(0, 200);
    }
  } catch { /* the link still shows, with the last known state */ }
  await env.DB.prepare('UPDATE pull_requests SET state = ?, title = ?, checked_at = ? WHERE post_id = ? AND url = ?')
    .bind(out.state, out.title, now(), row.post_id, row.url).run();
  return out;
}

export async function getPost(ctx, id) {
  const { env, user } = ctx;
  const post = await viewablePost(ctx, id);
  const config = await loadConfig(env);
  const [author, vote, following, attachments, history, prs, duplicates, original] = await Promise.all([
    post.author_id ? env.DB.prepare('SELECT id, name, avatar_url, COALESCE(shown_role, role) AS role FROM users WHERE id = ?').bind(post.author_id).first() : null,
    user ? env.DB.prepare('SELECT value FROM votes WHERE post_id = ? AND user_id = ?').bind(id, user.id).first() : null,
    user ? env.DB.prepare('SELECT muted FROM follows WHERE post_id = ? AND user_id = ?').bind(id, user.id).first() : null,
    env.DB.prepare('SELECT id, field, name, type, size FROM attachments WHERE post_id = ? AND comment_id IS NULL ORDER BY created_at').bind(id).all(),
    env.DB.prepare(`SELECT s.from_status, s.to_status, s.note, s.version, s.at, u.name, u.avatar_url, COALESCE(u.shown_role, u.role) AS role
      FROM status_changes s LEFT JOIN users u ON u.id = s.user_id WHERE s.post_id = ? ORDER BY s.at`).bind(id).all(),
    env.DB.prepare('SELECT * FROM pull_requests WHERE post_id = ? ORDER BY at').bind(id).all(),
    env.DB.prepare("SELECT id, title FROM posts WHERE duplicate_of = ? AND hidden_at IS NULL ORDER BY created_at").bind(id).all(),
    post.duplicate_of ? env.DB.prepare('SELECT id, title FROM posts WHERE id = ?').bind(post.duplicate_of).first() : null,
  ]);
  const edits = policy.isContributor(user)
    ? (await env.DB.prepare("SELECT COUNT(*) AS n FROM edits WHERE target_type = 'post' AND target_id = ?").bind(id).first()).n : 0;
  return json({
    post: {
      id: post.id, kind: post.kind, title: post.title, category: post.category, category_other: post.category_other,
      platforms: safeJson(post.platforms, []), fields: safeJson(post.fields, {}), visibility: post.visibility,
      hidden: !!post.hidden_at, status: post.status, fixed_in: post.fixed_in,
      duplicate_of: original || null, duplicates: duplicates.results,
      author: publicUser(author), anonymous: !post.author_id,
      score: post.rank_score, my_vote: vote?.value || 0, following: !!following && !following.muted,
      comment_count: post.comment_count, created_at: post.created_at, edited_at: post.edited_at,
      attachments: attachments.results, history: history.results,
      prs: await Promise.all(prs.results.map(r => prState(env, r))),
      edit_count: edits,
    },
    can: {
      edit: policy.canEditPost(user, post),
      vote: policy.canVote(user, post),
      comment: policy.canComment(user, post),
      visibility: policy.canSetVisibility(user, post),
      moderate: policy.canModerate(user),
      delete: policy.canDeletePost(user, post),
      administer: policy.canAdminister(user),
    },
  });
}

export async function editPost(ctx, id) {
  const { env, request, user } = ctx;
  const post = await loadPost(env, id);
  if (!policy.canEditPost(user, post)) fail(403, 'You can edit your post for 24 hours after posting', 'FORBIDDEN');
  const config = await loadConfig(env);
  const input = await readJson(request);
  const checked = validatePost(config, { ...input, kind: post.kind, visibility: post.visibility }, { signedIn: true });
  if (checked.errors) return json({ error: 'Some fields need a fix', code: 'INVALID', fields: checked.errors }, 400);
  const v = checked.value;
  const at = now();
  const before = { title: post.title, category: post.category, category_other: post.category_other, platforms: safeJson(post.platforms, []), fields: safeJson(post.fields, {}) };
  await env.DB.batch([
    env.DB.prepare("INSERT INTO edits(target_type, target_id, before, editor_id, at) VALUES ('post', ?, ?, ?, ?)").bind(id, JSON.stringify(before), user.id, at),
    env.DB.prepare('UPDATE posts SET title = ?, category = ?, category_other = ?, platforms = ?, fields = ?, edited_at = ? WHERE id = ?')
      .bind(v.title, v.category, v.category_other, JSON.stringify(v.platforms), JSON.stringify(v.fields), at, id),
    env.DB.prepare('DELETE FROM posts_fts WHERE id = ?').bind(id),
    env.DB.prepare('INSERT INTO posts_fts(id, title, body) VALUES (?, ?, ?)').bind(id, v.title, searchBody(config, post.kind, v.fields)),
  ]);
  const failed = await attachFiles(env, config, post.kind, v.attachments, { postId: id, at });
  return json({ ok: true, failed_attachments: failed });
}

export async function editHistory(ctx, id) {
  const { env, user } = ctx;
  if (!policy.isContributor(user)) fail(403, 'Only contributors see edits', 'FORBIDDEN');
  const type = ctx.url.searchParams.get('type') === 'comment' ? 'comment' : 'post';
  const { results } = await env.DB.prepare(
    `SELECT e.before, e.at, u.name FROM edits e LEFT JOIN users u ON u.id = e.editor_id
     WHERE e.target_type = ? AND e.target_id = ? ORDER BY e.at DESC`).bind(type, id).all();
  return json({ edits: results.map(r => ({ ...r, before: safeJson(r.before, {}) })) });
}

export async function deletePost(ctx, id) {
  const { env, user } = ctx;
  const post = await loadPost(env, id);
  if (!policy.canDeletePost(user, post)) fail(403, 'You cannot delete this post', 'FORBIDDEN');
  const { results: files } = await env.DB.prepare(
    'SELECT r2_key FROM attachments WHERE post_id = ? OR comment_id IN (SELECT id FROM comments WHERE post_id = ?)').bind(id, id).all();
  await deleteFiles(env, files.map(f => f.r2_key));
  await addToRank(env, post.duplicate_of, -post.score);
  await env.DB.batch([
    env.DB.prepare('UPDATE posts SET duplicate_of = NULL WHERE duplicate_of = ?').bind(id),
    env.DB.prepare('DELETE FROM attachments WHERE post_id = ? OR comment_id IN (SELECT id FROM comments WHERE post_id = ?)').bind(id, id),
    env.DB.prepare("DELETE FROM reports WHERE post_id = ?").bind(id),
    env.DB.prepare('DELETE FROM posts_fts WHERE id = ?').bind(id),
    env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(id),
  ]);
  if (post.author_id !== user.id) await audit(env, user, 'post.delete', id, post.title);
  return json({ ok: true });
}

export async function vote(ctx, id) {
  const { env, request, user } = ctx;
  if (!user) fail(401, 'Sign in to vote', 'SIGN_IN');
  const post = await loadPost(env, id);
  if (!policy.canVote(user, post)) fail(403, 'You cannot vote on this post', 'FORBIDDEN');
  const { value } = await readJson(request);
  if (![1, -1, 0].includes(value)) fail(400, 'A vote is 1, -1 or 0', 'INVALID');
  await hit(env, 'vote', user.id);
  const old = (await env.DB.prepare('SELECT value FROM votes WHERE post_id = ? AND user_id = ?').bind(id, user.id).first())?.value || 0;
  if (old !== value) {
    await env.DB.batch([
      value
        ? env.DB.prepare('INSERT INTO votes(post_id, user_id, value) VALUES (?, ?, ?) ON CONFLICT(post_id, user_id) DO UPDATE SET value = excluded.value').bind(id, user.id, value)
        : env.DB.prepare('DELETE FROM votes WHERE post_id = ? AND user_id = ?').bind(id, user.id),
      env.DB.prepare('UPDATE posts SET score = score + ?, rank_score = rank_score + ? WHERE id = ?').bind(value - old, value - old, id),
    ]);
    await addToRank(env, post.duplicate_of, value - old);
  }
  if (value === 1) await follow(env, id, user.id);
  const score = await env.DB.prepare('SELECT rank_score FROM posts WHERE id = ?').bind(id).first('rank_score');
  return json({ score, my_vote: value });
}

export async function setStatus(ctx, id) {
  const { env, request, user } = ctx;
  if (!policy.canModerate(user)) fail(403, 'Only contributors change the status', 'FORBIDDEN');
  const post = await loadPost(env, id);
  const config = await loadConfig(env);
  const input = await readJson(request);
  const status = statusesFor(config, post.kind).find(s => s.id === input.status);
  if (!status) fail(400, 'Choose a status', 'INVALID');
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 2000) || null : null;
  let version = null;
  if (status.version && input.version) {
    version = String(input.version).trim();
    if (!VERSION_RE.test(version)) fail(400, 'Write the version like v1.2.1', 'INVALID');
    if (!version.startsWith('v')) version = `v${version}`;
  }
  let duplicateOf = null;
  if (status.duplicate) {
    const target = String(input.duplicate_of || '').trim().replace(/^.*\/p\//, '').replace(/[/?#].*$/, '');
    if (target === id) fail(400, 'A post cannot duplicate itself', 'INVALID');
    duplicateOf = (await loadPost(env, target)).id;
  }
  const at = now();
  await env.DB.batch([
    env.DB.prepare('UPDATE posts SET status = ?, fixed_in = ?, duplicate_of = ?, last_activity_at = ?, closed_at = ? WHERE id = ?')
      .bind(status.id, version, duplicateOf, at, status.closed ? post.closed_at || at : null, id),
    env.DB.prepare('INSERT INTO status_changes(post_id, from_status, to_status, note, version, user_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, post.status, status.id, note, version, user.id, at),
  ]);
  if (duplicateOf !== post.duplicate_of) {
    await addToRank(env, post.duplicate_of, -post.score);
    await addToRank(env, duplicateOf, post.score);
  }
  const text = `${status.label}${version ? ` in ${version}` : ''}${note ? `: ${note.slice(0, 120)}` : ''}`;
  await notify(ctx, post, 'status', text, user.id);
  return json({ ok: true });
}

export async function setMeta(ctx, id) {
  const { env, request, user } = ctx;
  if (!policy.canModerate(user)) fail(403, 'Only contributors change the category', 'FORBIDDEN');
  const post = await loadPost(env, id);
  const config = await loadConfig(env);
  const input = await readJson(request);
  const sets = [];
  const args = [];
  if (input.category !== undefined) {
    const c = config.categories.find(c => c.id === input.category && (!c.kinds || c.kinds.includes(post.kind)));
    if (!c) fail(400, 'Choose a category', 'INVALID');
    const other = c.id === 'other' ? String(input.category_other || post.category_other || '').trim().slice(0, 60) || null : null;
    sets.push('category = ?', 'category_other = ?'); args.push(c.id, other);
  }
  if (input.title !== undefined) {
    const t = String(input.title).trim().replace(/\s+/g, ' ');
    if (t.length < TITLE_MIN || t.length > TITLE_MAX) fail(400, `The title needs ${TITLE_MIN} to ${TITLE_MAX} characters`, 'INVALID');
    sets.push('title = ?'); args.push(t);
    await env.DB.prepare('UPDATE posts_fts SET title = ? WHERE id = ?').bind(t, id).run();
  }
  if (!sets.length) fail(400, 'Nothing to change', 'INVALID');
  await env.DB.prepare(`UPDATE posts SET ${sets.join(', ')} WHERE id = ?`).bind(...args, id).run();
  await audit(env, user, 'post.meta', id, JSON.stringify({ title: post.title, category: input.category, renamed: input.title }).slice(0, 300));
  return json({ ok: true });
}

export async function addPr(ctx, id) {
  const { env, request, user } = ctx;
  if (!policy.canModerate(user)) fail(403, 'Only contributors attach pull requests', 'FORBIDDEN');
  const post = await loadPost(env, id);
  const url = String((await readJson(request)).url || '').trim().replace(/\/(files|commits|checks)\/?$/, '');
  if (!PR_RE.test(url)) fail(400, 'Paste a GitHub pull request link, like https://github.com/owner/repo/pull/123', 'INVALID');
  const at = now();
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO pull_requests(post_id, url, added_by, at) VALUES (?, ?, ?, ?)').bind(id, url, user.id, at),
    env.DB.prepare('UPDATE posts SET last_activity_at = ? WHERE id = ?').bind(at, id),
  ]);
  const m = PR_RE.exec(url);
  await notify(ctx, post, 'pr', `Pull request attached: ${m[1]}/${m[2]}#${m[3]}`, user.id);
  return json({ ok: true });
}

export async function removePr(ctx, id) {
  const { env, url, user } = ctx;
  if (!policy.canModerate(user)) fail(403, 'Only contributors remove pull requests', 'FORBIDDEN');
  await env.DB.prepare('DELETE FROM pull_requests WHERE post_id = ? AND url = ?').bind(id, url.searchParams.get('url') || '').run();
  return json({ ok: true });
}

export async function setVisibility(ctx, id) {
  const { env, request, user } = ctx;
  const post = await loadPost(env, id);
  if (!policy.canSetVisibility(user, post)) fail(403, 'You cannot change who sees this post', 'FORBIDDEN');
  const { visibility } = await readJson(request);
  if (visibility !== 'public' && visibility !== 'unlisted') fail(400, 'Choose Public or Unlisted', 'INVALID');
  if (visibility === post.visibility) return json({ ok: true });
  await env.DB.prepare('UPDATE posts SET visibility = ?, last_activity_at = ? WHERE id = ?').bind(visibility, now(), id).run();
  if (post.author_id !== user.id) await audit(env, user, `post.${visibility === 'public' ? 'publish' : 'unlist'}`, id, post.title);
  if (visibility === 'public' && post.author_id !== user.id) await notify(ctx, post, 'published', 'Your post is now public', user.id);
  return json({ ok: true });
}

export async function setHidden(ctx, id) {
  const { env, request, user } = ctx;
  if (!policy.canModerate(user)) fail(403, 'Only contributors hide posts', 'FORBIDDEN');
  const post = await loadPost(env, id);
  const { hidden } = await readJson(request);
  await env.DB.prepare('UPDATE posts SET hidden_at = ? WHERE id = ?').bind(hidden ? now() : null, id).run();
  await audit(env, user, hidden ? 'post.hide' : 'post.unhide', id, post.title);
  return json({ ok: true });
}

export async function setFollow(ctx, id) {
  const { env, request, user } = ctx;
  if (!user) fail(401, 'Sign in to follow posts', 'SIGN_IN');
  await viewablePost(ctx, id);
  const { follow: on } = await readJson(request);
  await env.DB.prepare('INSERT INTO follows(post_id, user_id, muted) VALUES (?, ?, ?) ON CONFLICT(post_id, user_id) DO UPDATE SET muted = excluded.muted')
    .bind(id, user.id, on ? 0 : 1).run();
  return json({ following: !!on });
}

// Contributors' inbox: unlisted posts from people who were not signed in, and open reports.
export async function inbox(ctx) {
  const { env, user } = ctx;
  if (!policy.canModerate(user)) fail(403, 'Only contributors see the inbox', 'FORBIDDEN');
  const [anon, reports] = await Promise.all([
    env.DB.prepare(`SELECT id, kind, title, status, created_at, comment_count FROM posts
      WHERE author_id IS NULL AND visibility = 'unlisted' AND hidden_at IS NULL ORDER BY created_at DESC LIMIT 100`).all(),
    env.DB.prepare(`SELECT r.*, u.name AS reporter, p.title AS post_title,
        (SELECT substr(body, 1, 200) FROM comments c WHERE c.id = r.target_id) AS excerpt
      FROM reports r LEFT JOIN users u ON u.id = r.user_id LEFT JOIN posts p ON p.id = r.post_id
      WHERE r.resolved_at IS NULL ORDER BY r.created_at DESC LIMIT 100`).all(),
  ]);
  return json({ anonymous: anon.results, reports: reports.results });
}

export { statusOf };
