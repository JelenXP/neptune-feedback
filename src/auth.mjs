// Sign-in with Discord or GitHub, and the session cookie.
//
// Only the provider's account id, a display name and an avatar are stored. No email,
// no tokens: the provider's access token is used once to read the profile and dropped.

import { fail, json, randomId, sha256, now, DAY, parseCookies } from './util.mjs';

export const SESSION_COOKIE = 'nf_session';
const SESSION_MS = 30 * DAY;
const STATE_MS = 10 * 60_000;

const PROVIDERS = {
  discord: {
    authorize: 'https://discord.com/oauth2/authorize',
    token: 'https://discord.com/api/oauth2/token',
    scope: 'identify',
    id: env => env.DISCORD_CLIENT_ID,
    secret: env => env.DISCORD_CLIENT_SECRET,
    async profile(token) {
      const r = await fetch('https://discord.com/api/users/@me', { headers: { authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error(`discord profile ${r.status}`);
      const u = await r.json();
      return {
        id: String(u.id),
        handle: u.username,
        name: u.global_name || u.username,
        avatar: u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=96` : null,
      };
    },
  },
  github: {
    authorize: 'https://github.com/login/oauth/authorize',
    token: 'https://github.com/login/oauth/access_token',
    scope: '',
    id: env => env.GITHUB_CLIENT_ID,
    secret: env => env.GITHUB_CLIENT_SECRET,
    async profile(token, env) {
      const r = await fetch('https://api.github.com/user', { headers: ghHeaders(token) });
      if (!r.ok) throw new Error(`github profile ${r.status}`);
      const u = await r.json();
      return { id: String(u.id), handle: u.login, name: u.name || u.login, avatar: u.avatar_url || null,
        repoRole: await githubRepoRole(env, token, u) };
    },
  },
};

const ghHeaders = token => ({ authorization: `Bearer ${token}`, 'user-agent': 'neptune-feedback', accept: 'application/vnd.github+json' });

// What a GitHub account is in the app's repository (GITHUB_REPO, "owner/name"):
// the owner and anyone in GITHUB_MAINTAINERS are developers, anyone in the public list of
// contributors is a contributor. Who else can merge is not public, so maintainers besides
// the owner are named by hand. Asked with the person's own sign-in token, so the shared
// rate limit of Cloudflare's addresses does not apply. Any failure gives null: no change.
export async function githubRepoRole(env, token, u) {
  const repo = String(env.GITHUB_REPO || '').trim();
  if (!repo || !u?.id) return null;
  try {
    const maintainers = String(env.GITHUB_MAINTAINERS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (maintainers.includes(String(u.login).toLowerCase())) return 'developer';
    const r = await fetch(`https://api.github.com/repos/${repo}`, { headers: ghHeaders(token) });
    if (!r.ok) return null;
    if ((await r.json()).owner?.id === u.id) return 'developer';
    for (let page = 1; page <= 5; page++) {
      const c = await fetch(`https://api.github.com/repos/${repo}/contributors?per_page=100&page=${page}`, { headers: ghHeaders(token) });
      if (!c.ok) return null;
      const list = await c.json();
      if (list.some(x => x.id === u.id)) return 'contributor';
      if (list.length < 100) break;
    }
    return 'user';
  } catch { return null; }
}

const RANK = { user: 0, contributor: 1, developer: 2 };

// Raises an account to the role it has in the repository. It never lowers one, and leaves
// alone anyone whose role a developer has set by hand (recorded in the audit log).
async function applyRepoRole(env, userId, repoRole) {
  if (!RANK[repoRole]) return;
  const row = await env.DB.prepare('SELECT role FROM users WHERE id = ?').bind(userId).first();
  if (!row || RANK[repoRole] <= RANK[row.role]) return;
  const manual = await env.DB.prepare("SELECT 1 FROM audit WHERE action = 'user.role' AND target = ? LIMIT 1").bind(userId).first();
  if (manual) return;
  await env.DB.prepare("UPDATE users SET role = ?, role_source = 'bootstrap' WHERE id = ?").bind(repoRole, userId).run();
}

export const enabledProviders = env => Object.keys(PROVIDERS).filter(p => PROVIDERS[p].id(env) && PROVIDERS[p].secret(env));

const isLocal = url => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
export const devLoginEnabled = (env, url) => env.DEV_LOGIN === '1' && isLocal(url);

// Only a path on this site, so a sign-in can never be bounced to someone else's page.
const safeReturn = r => (typeof r === 'string' && /^\/(?![/\\])[\w\-./?=&%#]*$/.test(r) ? r : '/');

function cookie(url, value, maxAge) {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${url.protocol === 'https:' || isLocal(url) ? '; Secure' : ''}`;
}

export async function currentUser(env, request) {
  const token = parseCookies(request.headers.get('cookie'))[SESSION_COOKIE];
  if (!token || token.length > 100) return null;
  const hash = await sha256(token);
  const row = await env.DB.prepare(
    `SELECT u.*, s.expires_at AS session_expires FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`).bind(hash, now()).first();
  if (!row) return null;
  // Keep an active session going: push the expiry out again at most once a day.
  if (row.session_expires - now() < SESSION_MS - DAY) {
    await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').bind(now() + SESSION_MS, hash).run();
  }
  delete row.session_expires;
  row.token_hash = hash;
  return row;
}

async function startSession(env, url, userId) {
  const token = randomId(32);
  await env.DB.prepare('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256(token), userId, now() + SESSION_MS).run();
  return cookie(url, token, SESSION_MS / 1000);
}

// BOOTSTRAP_DEVELOPERS lists accounts that get the developer role, as provider:id.
// provider:id=contributor gives the developer's rights but shows the person as a contributor.
function bootstrapRole(env, provider, providerId) {
  for (const entry of String(env.BOOTSTRAP_DEVELOPERS || '').split(',').map(s => s.trim()).filter(Boolean)) {
    const [who, shown] = entry.split('=').map(s => s.trim());
    if (who === `${provider}:${providerId}`) return { shown: ['user', 'contributor'].includes(shown) ? shown : null };
  }
  return null;
}

// Finds or creates the account behind a provider profile. With linkUserId, attaches the
// provider to that signed-in account instead.
export async function upsertIdentity(env, provider, profile, linkUserId = null) {
  const existing = await env.DB.prepare('SELECT user_id FROM identities WHERE provider = ? AND provider_id = ?')
    .bind(provider, profile.id).first();
  let userId = existing?.user_id;
  if (linkUserId) {
    if (userId && userId !== linkUserId) fail(409, `This ${provider} account is already connected to another account`, 'IDENTITY_TAKEN');
    userId = linkUserId;
    if (!existing) {
      await env.DB.prepare('INSERT INTO identities(provider, provider_id, user_id, handle) VALUES (?, ?, ?, ?)')
        .bind(provider, profile.id, userId, profile.handle || null).run();
    }
  } else if (!userId) {
    userId = randomId();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO users(id, name, avatar_url, created_at) VALUES (?, ?, ?, ?)')
        .bind(userId, profile.name.slice(0, 60), profile.avatar, now()),
      env.DB.prepare('INSERT INTO identities(provider, provider_id, user_id, handle) VALUES (?, ?, ?, ?)')
        .bind(provider, profile.id, userId, profile.handle || null),
    ]);
  } else {
    await env.DB.prepare('UPDATE users SET name = ?, avatar_url = ? WHERE id = ?').bind(profile.name.slice(0, 60), profile.avatar, userId).run();
    await env.DB.prepare('UPDATE identities SET handle = ? WHERE provider = ? AND provider_id = ?').bind(profile.handle || null, provider, profile.id).run();
  }
  const boot = bootstrapRole(env, provider, profile.id);
  if (boot) {
    await env.DB.prepare("UPDATE users SET role = 'developer', role_source = 'bootstrap', shown_role = ? WHERE id = ?").bind(boot.shown, userId).run();
  }
  if (profile.repoRole) await applyRepoRole(env, userId, profile.repoRole);
  return userId;
}

export async function startSignIn(ctx, provider) {
  const { env, url, user } = ctx;
  const p = PROVIDERS[provider];
  if (!p || !p.id(env)) fail(404, 'This sign-in is not set up', 'NO_PROVIDER');
  const state = randomId(24);
  const link = url.searchParams.get('link') === '1' && user ? user.id : null;
  await env.DB.prepare('INSERT INTO oauth_states(state, provider, link_user_id, return_to, expires_at) VALUES (?, ?, ?, ?, ?)')
    .bind(state, provider, link, safeReturn(url.searchParams.get('return')), now() + STATE_MS).run();
  const to = new URL(p.authorize);
  to.searchParams.set('client_id', p.id(env));
  to.searchParams.set('redirect_uri', `${url.origin}/api/auth/callback/${provider}`);
  to.searchParams.set('response_type', 'code');
  to.searchParams.set('state', state);
  if (p.scope) to.searchParams.set('scope', p.scope);
  return Response.redirect(to.toString(), 302);
}

const redirect = (to, headers = {}) => new Response(null, { status: 302, headers: { location: to, ...headers } });

export async function finishSignIn(ctx, provider) {
  const { env, url } = ctx;
  const p = PROVIDERS[provider];
  if (!p) fail(404, 'Unknown sign-in', 'NO_PROVIDER');
  const state = url.searchParams.get('state') || '';
  const row = await env.DB.prepare('SELECT * FROM oauth_states WHERE state = ? AND provider = ?').bind(state, provider).first();
  await env.DB.prepare('DELETE FROM oauth_states WHERE state = ? OR expires_at < ?').bind(state, now()).run();
  if (!row || row.expires_at < now()) return redirect('/?signin=expired');
  const code = url.searchParams.get('code');
  if (!code) return redirect(`${row.return_to}${row.return_to.includes('?') ? '&' : '?'}signin=cancelled`);

  let profile;
  try {
    const tokenRes = await fetch(p.token, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        client_id: p.id(env), client_secret: p.secret(env), grant_type: 'authorization_code',
        code, redirect_uri: `${url.origin}/api/auth/callback/${provider}`,
      }),
    });
    const token = (await tokenRes.json()).access_token;
    if (!token) throw new Error(`no token (${tokenRes.status})`);
    profile = await p.profile(token, env);
  } catch (e) {
    console.error('sign-in failed', provider, e.message);
    return redirect('/?signin=failed');
  }
  let userId;
  try { userId = await upsertIdentity(env, provider, profile, row.link_user_id); }
  catch (e) { if (e.code === 'IDENTITY_TAKEN') return redirect('/me?link=taken'); throw e; }
  if (row.link_user_id) return redirect('/me?link=done');
  return redirect(row.return_to, { 'set-cookie': await startSession(env, url, userId) });
}

// Local testing only: sign in as a made-up account with a chosen role.
export async function devSignIn(ctx) {
  const { env, url } = ctx;
  if (!devLoginEnabled(env, url)) fail(404, 'Not found', 'NOT_FOUND');
  const name = (url.searchParams.get('name') || 'Tester').slice(0, 40);
  const role = ['user', 'contributor', 'developer'].includes(url.searchParams.get('role')) ? url.searchParams.get('role') : 'user';
  const userId = await upsertIdentity(env, 'dev', { id: name.toLowerCase(), name, handle: name, avatar: null });
  await env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(role, userId).run();
  return redirect(safeReturn(url.searchParams.get('return')), { 'set-cookie': await startSession(env, url, userId) });
}

export async function signOut(ctx) {
  const { env, url, user } = ctx;
  if (user) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(user.token_hash).run();
  return json({ ok: true }, 200, { 'set-cookie': cookie(url, '', 0) });
}

export const publicUser = u => (u ? { id: u.id, name: u.name, avatar_url: u.avatar_url, role: u.role } : null);

export const me = async ctx => json(await meData(ctx));

export async function meData(ctx) {
  const { env, user, url } = ctx;
  if (!user) return { user: null, providers: enabledProviders(env), dev_login: devLoginEnabled(env, url) };
  const { results } = await env.DB.prepare('SELECT provider, handle FROM identities WHERE user_id = ?').bind(user.id).all();
  const unread = await env.DB.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').bind(user.id).first();
  return {
    user: { ...publicUser(user), blocked: !!user.blocked_at },
    identities: results,
    providers: enabledProviders(env),
    unread: unread?.n || 0,
    dev_login: devLoginEnabled(env, url),
  };
}

// Deletes the account. Posts and comments stay, without a name, unless the person deleted them first.
export async function deleteAccount(ctx) {
  const { env, user, url } = ctx;
  if (!user) fail(401, 'Sign in first', 'SIGN_IN');
  await env.DB.batch([
    // Their votes go with the account, so take them off the scores first.
    env.DB.prepare(`UPDATE posts SET
        score = score - COALESCE((SELECT value FROM votes v WHERE v.post_id = posts.id AND v.user_id = ?1), 0),
        rank_score = rank_score - COALESCE((SELECT value FROM votes v WHERE v.post_id = posts.id AND v.user_id = ?1), 0)
          - COALESCE((SELECT SUM(v.value) FROM votes v JOIN posts d ON d.id = v.post_id WHERE d.duplicate_of = posts.id AND v.user_id = ?1), 0)
      WHERE id IN (SELECT post_id FROM votes WHERE user_id = ?1)
         OR id IN (SELECT d.duplicate_of FROM votes v JOIN posts d ON d.id = v.post_id WHERE v.user_id = ?1)`).bind(user.id),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id),
  ]);
  return json({ ok: true }, 200, { 'set-cookie': cookie(url, '', 0) });
}
