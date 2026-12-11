// NepTune Feedback: one Worker for the pages (static assets), the JSON API under /api,
// and the files under /files.

import { HttpError, fail, json, readJson, now } from './util.mjs';
import * as auth from './auth.mjs';
import * as posts from './posts.mjs';
import * as comments from './comments.mjs';
import * as uploads from './uploads.mjs';
import * as admin from './admin.mjs';
import { loadConfig, publicConfig } from './config.mjs';
import { validSubscription } from './push.mjs';
import { loadPost } from './posts.mjs';
import { drainOutbox } from './notify.mjs';

const ID = '([a-z2-7]{26})';
const routes = [
  ['GET', '/api/config', async ctx => json(publicConfig(ctx.env, await loadConfig(ctx.env)))],
  // Everything a page needs to start, in one request: who is signed in and the site's settings.
  ['GET', '/api/boot', async ctx => json({ ...(await auth.meData(ctx)), config: publicConfig(ctx.env, await loadConfig(ctx.env)) })],
  ['GET', '/api/me', auth.me],
  ['DELETE', '/api/me', auth.deleteAccount],
  ['POST', '/api/auth/logout', auth.signOut],
  ['GET', '/api/auth/dev', auth.devSignIn],
  ['GET', '/api/auth/callback/(discord|github)', auth.finishSignIn],
  ['GET', '/api/auth/(discord|github)', auth.startSignIn],

  ['GET', '/api/posts', posts.listPosts],
  ['POST', '/api/posts', posts.createPost],
  ['GET', '/api/similar', posts.similarPosts],
  ['GET', `/api/posts/${ID}`, posts.getPost],
  ['PATCH', `/api/posts/${ID}`, posts.editPost],
  ['DELETE', `/api/posts/${ID}`, posts.deletePost],
  ['GET', `/api/posts/${ID}/edits`, posts.editHistory],
  ['POST', `/api/posts/${ID}/vote`, posts.vote],
  ['POST', `/api/posts/${ID}/status`, posts.setStatus],
  ['POST', `/api/posts/${ID}/meta`, posts.setMeta],
  ['POST', `/api/posts/${ID}/prs`, posts.addPr],
  ['DELETE', `/api/posts/${ID}/prs`, posts.removePr],
  ['POST', `/api/posts/${ID}/visibility`, posts.setVisibility],
  ['POST', `/api/posts/${ID}/hide`, posts.setHidden],
  ['POST', `/api/posts/${ID}/follow`, posts.setFollow],
  ['GET', `/api/posts/${ID}/comments`, comments.listComments],
  ['POST', `/api/posts/${ID}/comments`, comments.addComment],
  ['PATCH', `/api/comments/${ID}`, comments.editComment],
  ['DELETE', `/api/comments/${ID}`, comments.deleteComment],
  ['POST', `/api/comments/${ID}/moderate`, comments.moderateComment],
  ['POST', '/api/reports', comments.report],
  ['POST', `/api/reports/${ID}/resolve`, comments.resolveReport],
  ['PUT', '/api/uploads', uploads.upload],
  ['GET', '/api/notifications', comments.notifications],
  ['POST', '/api/notifications/read', comments.readNotifications],
  ['POST', '/api/push/subscribe', subscribe],
  ['POST', '/api/push/unsubscribe', unsubscribe],
  ['GET', '/api/inbox', posts.inbox],

  ['GET', '/api/admin/users', admin.listUsers],
  ['POST', `/api/admin/users/${ID}`, admin.updateUser],
  ['GET', '/api/admin/config', admin.getConfig],
  ['PUT', '/api/admin/config/([a-z_]+)', admin.putConfig],
  ['GET', '/api/admin/audit', admin.auditLog],
  ['GET', '/api/admin/stats', admin.stats],

  ['GET', `/files/${ID}`, uploads.serveFile],
].map(([method, path, handler]) => [method, new RegExp(`^${path}$`), handler]);

// A browser can subscribe as a signed-in user (every post they follow) or, for an
// anonymous author, for one post.
async function subscribe(ctx) {
  const { env, request, user } = ctx;
  const { subscription: sub, post_id: postId } = await readJson(request);
  if (!sub || !validSubscription(sub)) fail(400, 'This browser gave an unusable subscription', 'INVALID');
  if (!user && !postId) fail(401, 'Sign in first', 'SIGN_IN');
  const forPost = user ? null : (await loadPost(env, postId)).id;
  await env.DB.prepare(`INSERT OR REPLACE INTO push_subscriptions(endpoint, post_id, user_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(sub.endpoint, forPost, user?.id || null, sub.keys.p256dh, sub.keys.auth, now()).run();
  return json({ ok: true });
}

async function unsubscribe(ctx) {
  const { endpoint } = await readJson(ctx.request);
  await ctx.env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(String(endpoint || '')).run();
  return json({ ok: true });
}

// Changes must come from this site's own pages: same Origin, and a header a plain form cannot set.
function checkCsrf(request, url) {
  if (request.method === 'GET' || request.method === 'HEAD') return;
  const origin = request.headers.get('origin');
  if (origin !== url.origin || request.headers.get('x-requested-with') !== 'fetch') fail(403, 'This request did not come from the site', 'CSRF');
}

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com",
  "frame-src https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://cdn.discordapp.com https://avatars.githubusercontent.com",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

async function page(request, env, url) {
  // Every post's address shows the same page, which loads the post itself.
  const path = /^\/p\/[a-z2-7]{26}\/?$/.test(url.pathname) ? '/p/' : null;
  const res = await env.ASSETS.fetch(path ? new Request(new URL(path, url), request) : request);
  if (!(res.headers.get('content-type') || '').includes('text/html')) return res;
  const out = new Response(res.body, res);
  out.headers.set('content-security-policy', CSP);
  out.headers.set('x-content-type-options', 'nosniff');
  out.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  out.headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  return out;
}

export async function handle(request, env, execCtx) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/files/')) return page(request, env, url);
  try {
    const route = routes.find(([m, re]) => m === request.method && re.test(url.pathname));
    if (!route) fail(404, 'Not found', 'NOT_FOUND');
    const [, re, handler] = route;
    const ctx = { env, request, url, user: null, waitUntil: execCtx?.waitUntil?.bind(execCtx) };
    if (url.pathname.startsWith('/api/')) checkCsrf(request, url);
    ctx.user = await auth.currentUser(env, request);
    return await handler(ctx, ...re.exec(url.pathname).slice(1));
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong on the server. Try again', code: 'SERVER' }, 500);
  }
}

export default {
  fetch: handle,
  async scheduled(_event, env) {
    await uploads.cleanup(env);
    await drainOutbox(env);
  },
};
