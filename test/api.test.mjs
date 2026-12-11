import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, signIn, bugInput } from './helpers.mjs';

let env;
beforeEach(() => { env = makeEnv(); });

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

test('a visitor posts unlisted: not in the list, readable by link, in the inbox', async () => {
  const made = await call(env, 'POST', '/api/posts', { body: bugInput({ visibility: 'public' }) });
  assert.equal(made.status, 201);
  assert.equal(made.data.visibility, 'unlisted');
  const list = await call(env, 'GET', '/api/posts');
  assert.equal(list.data.posts.length, 0);
  const byLink = await call(env, 'GET', `/api/posts/${made.data.id}`);
  assert.equal(byLink.data.post.title, 'Lyrics drift after seeking');
  assert.equal(byLink.data.post.anonymous, true);
  assert.equal(byLink.data.can.comment, false);
  const contributor = await signIn(env, 'Cora', 'contributor');
  const inbox = await call(env, 'GET', '/api/inbox', { as: contributor });
  assert.deepEqual(inbox.data.anonymous.map(p => p.id), [made.data.id]);
  assert.equal((await call(env, 'GET', '/api/inbox', { as: await signIn(env, 'Uma') })).status, 403);
});

test('a contributor publishes an anonymous post and its address stays the same', async () => {
  const { data: { id } } = await call(env, 'POST', '/api/posts', { body: bugInput() });
  const contributor = await signIn(env, 'Cora', 'contributor');
  assert.equal((await call(env, 'POST', `/api/posts/${id}/visibility`, { as: contributor, body: { visibility: 'public' } })).status, 200);
  const list = await call(env, 'GET', '/api/posts');
  assert.deepEqual(list.data.posts.map(p => p.id), [id]);
  assert.equal((await call(env, 'GET', `/api/posts/${id}`)).status, 200);
});

test('a signed-in author picks public or unlisted', async () => {
  const me = await signIn(env, 'Uma');
  const pub = await call(env, 'POST', '/api/posts', { as: me, body: bugInput() });
  const unl = await call(env, 'POST', '/api/posts', { as: me, body: bugInput({ title: 'Another bug here', visibility: 'unlisted' }) });
  assert.equal(pub.data.visibility, 'public');
  assert.equal(unl.data.visibility, 'unlisted');
  const list = await call(env, 'GET', '/api/posts');
  assert.deepEqual(list.data.posts.map(p => p.id), [pub.data.id]);
  const mine = await call(env, 'GET', '/api/posts?scope=mine', { as: me });
  assert.equal(mine.data.posts.length, 2);
});

test('invalid posts come back with a message per field', async () => {
  const res = await call(env, 'POST', '/api/posts', { body: bugInput({ title: 'no', platforms: [] }) });
  assert.equal(res.status, 400);
  assert.ok(res.data.fields.title && res.data.fields.platforms);
});

test('votes go up, down and away, one per person', async () => {
  const author = await signIn(env, 'Uma');
  const { data: { id } } = await call(env, 'POST', '/api/posts', { as: author, body: bugInput() });
  await call(env, 'POST', `/api/posts/${id}/vote`, { as: author, body: { value: 0 } }); // count from 0, without the author's own upvote
  const a = await signIn(env, 'Ann');
  const b = await signIn(env, 'Ben');
  assert.equal((await call(env, 'POST', `/api/posts/${id}/vote`, { as: a, body: { value: 1 } })).data.score, 1);
  assert.equal((await call(env, 'POST', `/api/posts/${id}/vote`, { as: a, body: { value: 1 } })).data.score, 1);
  assert.equal((await call(env, 'POST', `/api/posts/${id}/vote`, { as: b, body: { value: -1 } })).data.score, 0);
  assert.equal((await call(env, 'POST', `/api/posts/${id}/vote`, { as: a, body: { value: -1 } })).data.score, -2);
  assert.equal((await call(env, 'POST', `/api/posts/${id}/vote`, { as: b, body: { value: 0 } })).data.score, -1);
  assert.equal((await call(env, 'POST', `/api/posts/${id}/vote`, { body: { value: 1 } })).status, 401);
});

test('status changes keep a history with notes and versions, and closed posts leave the default list', async () => {
  const author = await signIn(env, 'Uma');
  const { data: { id } } = await call(env, 'POST', '/api/posts', { as: author, body: bugInput() });
  const c = await signIn(env, 'Cora', 'contributor');
  assert.equal((await call(env, 'POST', `/api/posts/${id}/status`, { as: author, body: { status: 'fixed' } })).status, 403);
  await call(env, 'POST', `/api/posts/${id}/status`, { as: c, body: { status: 'confirmed', note: 'Happens on my Pixel too' } });
  await call(env, 'POST', `/api/posts/${id}/status`, { as: c, body: { status: 'fixed', version: '1.2.1' } });
  const { data } = await call(env, 'GET', `/api/posts/${id}`);
  assert.equal(data.post.status, 'fixed');
  assert.equal(data.post.fixed_in, 'v1.2.1');
  assert.deepEqual(data.post.history.map(h => [h.from_status, h.to_status, h.note]), [['open', 'confirmed', 'Happens on my Pixel too'], ['confirmed', 'fixed', null]]);
  assert.equal((await call(env, 'GET', '/api/posts')).data.posts.length, 0);
  assert.equal((await call(env, 'GET', '/api/posts?closed=1')).data.posts.length, 1);
  // The author follows their post, so the bell has both changes.
  const bell = await call(env, 'GET', '/api/notifications', { as: author });
  assert.deepEqual(bell.data.notifications.map(n => n.text), ['Fixed in v1.2.1', 'Confirmed: Happens on my Pixel too']);
});

test('a duplicate points at the original, which shows both scores', async () => {
  const u = await signIn(env, 'Uma');
  const v = await signIn(env, 'Vic');
  const c = await signIn(env, 'Cora', 'contributor');
  const orig = (await call(env, 'POST', '/api/posts', { as: u, body: bugInput() })).data.id;
  const dup = (await call(env, 'POST', '/api/posts', { as: u, body: bugInput({ title: 'Lyrics are late' }) })).data.id;
  await call(env, 'POST', `/api/posts/${orig}/vote`, { as: u, body: { value: 0 } }); // count from 0, without the author's own upvote
  await call(env, 'POST', `/api/posts/${dup}/vote`, { as: u, body: { value: 0 } }); // count from 0, without the author's own upvote
  await call(env, 'POST', `/api/posts/${dup}/vote`, { as: v, body: { value: 1 } });
  await call(env, 'POST', `/api/posts/${orig}/vote`, { as: v, body: { value: 1 } });
  assert.equal((await call(env, 'POST', `/api/posts/${dup}/status`, { as: c, body: { status: 'duplicate', duplicate_of: dup } })).status, 400);
  await call(env, 'POST', `/api/posts/${dup}/status`, { as: c, body: { status: 'duplicate', duplicate_of: `https://example.workers.dev/p/${orig}` } });
  const { data } = await call(env, 'GET', `/api/posts/${orig}`);
  assert.equal(data.post.score, 2);
  assert.deepEqual(data.post.duplicates.map(d => d.id), [dup]);
  assert.equal((await call(env, 'GET', `/api/posts/${dup}`)).data.post.duplicate_of.id, orig);
});

test('contributors attach pull requests, others cannot', async () => {
  globalThis.caches = undefined;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ state: 'closed', merged_at: '2026-12-01', title: 'Fix lyrics sync' }));
  try {
    const u = await signIn(env, 'Uma');
    const c = await signIn(env, 'Cora', 'contributor');
    const { data: { id } } = await call(env, 'POST', '/api/posts', { as: u, body: bugInput() });
    assert.equal((await call(env, 'POST', `/api/posts/${id}/prs`, { as: u, body: { url: 'https://github.com/justshivv/Opentune/pull/170' } })).status, 403);
    assert.equal((await call(env, 'POST', `/api/posts/${id}/prs`, { as: c, body: { url: 'https://evil.example/pull/1' } })).status, 400);
    assert.equal((await call(env, 'POST', `/api/posts/${id}/prs`, { as: c, body: { url: 'https://github.com/justshivv/Opentune/pull/170/files' } })).status, 200);
    const { data } = await call(env, 'GET', `/api/posts/${id}`);
    assert.deepEqual(data.post.prs, [{ url: 'https://github.com/justshivv/Opentune/pull/170', repo: 'justshivv/Opentune', number: 170, state: 'merged', title: 'Fix lyrics sync' }]);
  } finally { globalThis.fetch = realFetch; }
});

test('comments: signed in only, pinned first, hidden from others, editable by the author', async () => {
  const u = await signIn(env, 'Uma');
  const v = await signIn(env, 'Vic');
  const c = await signIn(env, 'Cora', 'contributor');
  const { data: { id } } = await call(env, 'POST', '/api/posts', { as: u, body: bugInput() });
  assert.equal((await call(env, 'POST', `/api/posts/${id}/comments`, { body: { body: 'hi' } })).status, 401);
  const first = (await call(env, 'POST', `/api/posts/${id}/comments`, { as: v, body: { body: 'Probably the seek handler resets the offset' } })).data.id;
  const second = (await call(env, 'POST', `/api/posts/${id}/comments`, { as: c, body: { body: 'Confirmed, looking at it' } })).data.id;
  await call(env, 'POST', `/api/comments/${second}/moderate`, { as: c, body: { pinned: true } });
  let list = (await call(env, 'GET', `/api/posts/${id}/comments`)).data.comments;
  assert.deepEqual(list.map(x => x.id), [second, first]);
  assert.equal((await call(env, 'PATCH', `/api/comments/${first}`, { as: u, body: { body: 'mine now' } })).status, 403);
  assert.equal((await call(env, 'PATCH', `/api/comments/${first}`, { as: v, body: { body: 'Probably the seek handler' } })).status, 200);
  await call(env, 'POST', `/api/comments/${first}/moderate`, { as: c, body: { hidden: true } });
  list = (await call(env, 'GET', `/api/posts/${id}/comments`)).data.comments;
  assert.deepEqual(list.map(x => x.id), [second]);
  assert.equal((await call(env, 'GET', `/api/posts/${id}/comments`, { as: v })).data.comments.length, 2);
  assert.equal((await call(env, 'GET', `/api/posts/${id}`)).data.post.comment_count, 2);
  const bell = await call(env, 'GET', '/api/notifications', { as: u });
  assert.equal(bell.data.notifications.length, 2);
});

test('hidden posts disappear for everyone but moderators and the author', async () => {
  const u = await signIn(env, 'Uma');
  const c = await signIn(env, 'Cora', 'contributor');
  const { data: { id } } = await call(env, 'POST', '/api/posts', { as: u, body: bugInput() });
  await call(env, 'POST', `/api/posts/${id}/hide`, { as: c, body: { hidden: true } });
  assert.equal((await call(env, 'GET', `/api/posts/${id}`)).status, 404);
  assert.equal((await call(env, 'GET', `/api/posts/${id}`, { as: u })).data.post.hidden, true);
  assert.equal((await call(env, 'GET', '/api/posts')).data.posts.length, 0);
});

test('only developers give roles and block; a blocked user cannot write', async () => {
  const d = await signIn(env, 'Dev', 'developer');
  const c = await signIn(env, 'Cora', 'contributor');
  const u = await signIn(env, 'Uma');
  const users = (await call(env, 'GET', '/api/admin/users', { as: d })).data.users;
  const uma = users.find(x => x.name === 'Uma');
  assert.equal((await call(env, 'GET', '/api/admin/users', { as: c })).status, 403);
  assert.equal((await call(env, 'POST', `/api/admin/users/${uma.id}`, { as: c, body: { blocked: true } })).status, 403);
  assert.equal((await call(env, 'POST', `/api/admin/users/${uma.id}`, { as: d, body: { blocked: true } })).status, 200);
  assert.equal((await call(env, 'POST', '/api/posts', { as: u, body: bugInput() })).status, 403);
  assert.equal((await call(env, 'POST', `/api/admin/users/${uma.id}`, { as: d, body: { role: 'contributor', blocked: false } })).status, 200);
  assert.equal((await call(env, 'GET', '/api/me', { as: u })).data.user.role, 'contributor');
  const log = (await call(env, 'GET', '/api/admin/audit', { as: d })).data.entries.map(e => e.action);
  assert.deepEqual(log, ['user.unblock', 'user.role', 'user.block']);
});

test('developers change categories; bad config is refused', async () => {
  const d = await signIn(env, 'Dev', 'developer');
  const bad = await call(env, 'PUT', '/api/admin/config/categories', { as: d, body: { value: [{ id: 'Bad Id', label: 'x' }] } });
  assert.equal(bad.status, 400);
  const cats = [{ id: 'playback', label: 'Playback' }, { id: 'equalizer', label: 'Equalizer' }, { id: 'other', label: 'Other' }];
  assert.equal((await call(env, 'PUT', '/api/admin/config/categories', { as: d, body: { value: cats } })).status, 200);
  assert.deepEqual((await call(env, 'GET', '/api/config')).data.categories.map(c => c.id), ['playback', 'equalizer', 'other']);
  assert.equal((await call(env, 'POST', '/api/posts', { body: bugInput({ category: 'equalizer' }) })).status, 201);
});

test('search and similar posts find words in titles and text', async () => {
  const u = await signIn(env, 'Uma');
  await call(env, 'POST', '/api/posts', { as: u, body: bugInput() });
  await call(env, 'POST', '/api/posts', { as: u, body: bugInput({ title: 'Crash when downloading playlists', category: 'downloads' }) });
  assert.deepEqual((await call(env, 'GET', '/api/posts?q=drift')).data.posts.map(p => p.title), ['Lyrics drift after seeking']);
  assert.equal((await call(env, 'GET', '/api/similar?q=downloads crash')).data.posts[0].title, 'Crash when downloading playlists');
  assert.equal((await call(env, 'GET', '/api/posts?q=" OR 1')).status, 200);
  assert.equal((await call(env, 'GET', '/api/posts?category=downloads')).data.posts.length, 1);
  assert.equal((await call(env, 'GET', '/api/posts?platform=web')).data.posts.length, 0);
});

test('uploads are checked by content and follow their post', async () => {
  const bad = await call(env, 'PUT', '/api/uploads?name=x.png', { raw: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) });
  assert.equal(bad.status, 415);
  const img = await call(env, 'PUT', '/api/uploads?name=shot.png', { raw: PNG });
  assert.equal(img.status, 201);
  const made = await call(env, 'POST', '/api/posts', { body: bugInput({ attachments: { media: [img.data.id] } }) });
  assert.deepEqual(made.data.failed_attachments, []);
  const file = await call(env, 'GET', `/files/${img.data.id}`);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'image/png');
  // The same upload cannot be attached twice.
  const again = await call(env, 'POST', '/api/posts', { body: bugInput({ attachments: { media: [img.data.id] } }) });
  assert.deepEqual(again.data.failed_attachments, [img.data.id]);
  // Hidden post, hidden file.
  const c = await signIn(env, 'Cora', 'contributor');
  await call(env, 'POST', `/api/posts/${made.data.id}/hide`, { as: c, body: { hidden: true } });
  assert.equal((await call(env, 'GET', `/files/${img.data.id}`)).status, 404);
  assert.equal((await call(env, 'GET', `/files/${img.data.id}`, { as: c })).status, 200);
});

test('a log file must be text', async () => {
  const ok = await call(env, 'PUT', '/api/uploads?name=app.log', { raw: new TextEncoder().encode('12-11 10:00 I/Player: ready\n') });
  assert.equal(ok.data.kind, 'log');
  assert.equal((await call(env, 'PUT', '/api/uploads?name=app.log', { raw: new Uint8Array([0x41, 0, 0x42]) })).status, 415);
});

test('visitors are limited to three posts an hour', async () => {
  for (let i = 0; i < 3; i++) assert.equal((await call(env, 'POST', '/api/posts', { body: bugInput() })).status, 201);
  assert.equal((await call(env, 'POST', '/api/posts', { body: bugInput() })).status, 429);
});

test('changes from another site are refused', async () => {
  const res = await call(env, 'POST', '/api/posts', { body: bugInput(), headers: { origin: 'https://evil.example' } });
  assert.equal(res.status, 403);
  const noHeader = await call(env, 'POST', '/api/posts', { body: bugInput(), headers: { 'x-requested-with': '' } });
  assert.equal(noHeader.status, 403);
});

test('authors edit their post within a day, and the old text is kept for contributors', async () => {
  const u = await signIn(env, 'Uma');
  const c = await signIn(env, 'Cora', 'contributor');
  const { data: { id } } = await call(env, 'POST', '/api/posts', { as: u, body: bugInput() });
  assert.equal((await call(env, 'PATCH', `/api/posts/${id}`, { as: u, body: bugInput({ title: 'Lyrics drift after seeking on TV' }) })).status, 200);
  assert.equal((await call(env, 'PATCH', `/api/posts/${id}`, { as: c, body: bugInput() })).status, 403);
  env.DB.sql.prepare('UPDATE posts SET created_at = created_at - 90000000').run();
  assert.equal((await call(env, 'PATCH', `/api/posts/${id}`, { as: u, body: bugInput() })).status, 403);
  const edits = (await call(env, 'GET', `/api/posts/${id}/edits`, { as: c })).data.edits;
  assert.equal(edits[0].before.title, 'Lyrics drift after seeking');
});

test('deleting an account keeps posts without a name and removes its votes', async () => {
  const u = await signIn(env, 'Uma');
  const v = await signIn(env, 'Vic');
  const { data: { id } } = await call(env, 'POST', '/api/posts', { as: u, body: bugInput() });
  await call(env, 'POST', `/api/posts/${id}/vote`, { as: v, body: { value: 1 } });
  assert.equal((await call(env, 'DELETE', '/api/me', { as: v })).status, 200);
  assert.equal((await call(env, 'DELETE', '/api/me', { as: u })).status, 200);
  const { data } = await call(env, 'GET', `/api/posts/${id}`);
  assert.equal(data.post.score, 0);
  assert.equal(data.post.author, null);
});

test('developers delete posts and their files for good', async () => {
  const img = await call(env, 'PUT', '/api/uploads?name=shot.png', { raw: PNG });
  const { data: { id } } = await call(env, 'POST', '/api/posts', { body: bugInput({ attachments: { media: [img.data.id] } }) });
  const c = await signIn(env, 'Cora', 'contributor');
  const d = await signIn(env, 'Dev', 'developer');
  assert.equal((await call(env, 'DELETE', `/api/posts/${id}`, { as: c })).status, 403);
  assert.equal((await call(env, 'DELETE', `/api/posts/${id}`, { as: d })).status, 200);
  assert.equal(env.FILES.store.size, 0);
  assert.equal((await call(env, 'GET', `/api/posts/${id}`)).status, 404);
});

test('the dev sign-in exists only when switched on', async () => {
  const off = makeEnv({ DEV_LOGIN: undefined });
  assert.equal((await call(off, 'GET', '/api/auth/dev?name=x')).status, 404);
});

test('bootstrap developers get the role on sign-in', async () => {
  const { upsertIdentity } = await import('../src/auth.mjs');
  env.BOOTSTRAP_DEVELOPERS = 'discord:42';
  const id = await upsertIdentity(env, 'discord', { id: '42', name: 'Owner', handle: 'owner', avatar: null });
  const row = env.DB.sql.prepare('SELECT role, role_source FROM users WHERE id = ?').get(id);
  assert.deepEqual({ ...row }, { role: 'developer', role_source: 'bootstrap' });
});

test('a developer can be shown to others as a contributor', async () => {
  const { upsertIdentity } = await import('../src/auth.mjs');
  env.BOOTSTRAP_DEVELOPERS = 'discord:42, discord:77=contributor';
  const id = await upsertIdentity(env, 'discord', { id: '77', name: 'Quiet', handle: 'quiet', avatar: null });
  const row = env.DB.sql.prepare('SELECT role, shown_role FROM users WHERE id = ?').get(id);
  assert.deepEqual({ ...row }, { role: 'developer', shown_role: 'contributor' });

  // What others see: a post and a comment by them carry the contributor role.
  const dev = await signIn(env, 'Shown');
  const sid = env.DB.sql.prepare("SELECT id FROM users WHERE name = 'Shown'").get().id;
  env.DB.sql.prepare("UPDATE users SET role = 'developer', shown_role = 'contributor' WHERE id = ?").run(sid);
  const post = (await call(env, 'POST', '/api/posts', { as: dev, body: bugInput({ title: 'Shown role check' }) })).data;
  await call(env, 'POST', `/api/posts/${post.id}/comments`, { as: dev, body: { body: 'Looking into it.' } });
  const seen = (await call(env, 'GET', `/api/posts/${post.id}`)).data;
  assert.equal(seen.post.author.role, 'contributor');
  const { comments } = (await call(env, 'GET', `/api/posts/${post.id}/comments`)).data;
  assert.equal(comments.at(-1).author.role, 'contributor');
  // And the rights stay a developer's: only developers see the people list.
  assert.equal((await call(env, 'GET', '/api/admin/users', { as: dev })).status, 200);
});

test('similar posts ignore common words', async () => {
  const u = await signIn(env, 'Uma');
  await call(env, 'POST', '/api/posts', { as: u, body: bugInput({ title: 'Downloads stop when the screen turns off' }) });
  assert.equal((await call(env, 'GET', '/api/similar?q=App crashes when opening the podcast')).data.posts.length, 0);
  assert.equal((await call(env, 'GET', '/api/similar?q=downloads stopping')).data.posts.length, 1);
});

test('the author starts with their own upvote, anonymous posts at 0', async () => {
  const a = await signIn(env, 'Ada');
  const { id } = (await call(env, 'POST', '/api/posts', { as: a, body: bugInput({ title: 'Own upvote check' }) })).data;
  const mine = (await call(env, 'GET', `/api/posts/${id}`, { as: a })).data.post;
  assert.equal(mine.score, 1);
  assert.equal(mine.my_vote, 1);
  // Taking it back works like any vote.
  assert.equal((await call(env, 'POST', `/api/posts/${id}/vote`, { as: a, body: { value: 0 } })).data.score, 0);
  const anon = (await call(env, 'POST', '/api/posts', { body: bugInput({ title: 'Anonymous start check', visibility: 'unlisted' }) })).data;
  const seen = env.DB.sql.prepare('SELECT score, rank_score FROM posts WHERE id = ?').get(anon.id);
  assert.deepEqual({ ...seen }, { score: 0, rank_score: 0 });
});

test('GitHub sign-in gives the role the account has in the repository', async () => {
  const { githubRepoRole, upsertIdentity } = await import('../src/auth.mjs');
  const repoEnv = { GITHUB_REPO: 'owner/app', GITHUB_MAINTAINERS: 'CoLead' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    if (url.endsWith('/repos/owner/app')) return Response.json({ owner: { id: 1 } });
    if (url.includes('/contributors')) return Response.json([{ id: 1 }, { id: 2 }]);
    return new Response('', { status: 404 });
  };
  try {
    assert.equal(await githubRepoRole(repoEnv, 't', { id: 1, login: 'owner' }), 'developer');
    assert.equal(await githubRepoRole(repoEnv, 't', { id: 9, login: 'colead' }), 'developer');
    assert.equal(await githubRepoRole(repoEnv, 't', { id: 2, login: 'helper' }), 'contributor');
    assert.equal(await githubRepoRole(repoEnv, 't', { id: 3, login: 'someone' }), 'user');
    assert.equal(await githubRepoRole({}, 't', { id: 2, login: 'helper' }), null);
  } finally { globalThis.fetch = realFetch; }

  // The role is raised on sign-in, never lowered, and a role set by hand wins.
  env.BOOTSTRAP_DEVELOPERS = '';
  const id = await upsertIdentity(env, 'github', { id: '502', name: 'Helper', handle: 'helper', avatar: null, repoRole: 'contributor' });
  const role = () => env.DB.sql.prepare('SELECT role FROM users WHERE id = ?').get(id).role;
  assert.equal(role(), 'contributor');
  await upsertIdentity(env, 'github', { id: '502', name: 'Helper', handle: 'helper', avatar: null, repoRole: 'user' });
  assert.equal(role(), 'contributor');
  env.DB.sql.prepare("INSERT INTO audit(user_id, action, target, detail, at) VALUES ('x', 'user.role', ?, '', 0)").run(id);
  env.DB.sql.prepare("UPDATE users SET role = 'user' WHERE id = ?").run(id);
  await upsertIdentity(env, 'github', { id: '502', name: 'Helper', handle: 'helper', avatar: null, repoRole: 'developer' });
  assert.equal(role(), 'user');
});
