import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as p from '../src/policy.mjs';

const user = { id: 'u', role: 'user' };
const contributor = { id: 'c', role: 'contributor' };
const developer = { id: 'd', role: 'developer' };
const blocked = { id: 'b', role: 'contributor', blocked_at: 1 };
const post = { id: 'p', author_id: 'u', created_at: Date.now(), hidden_at: null };

test('anyone with the link reads a post, public or unlisted', () => {
  assert.ok(p.canViewPost(null, { ...post, visibility: 'unlisted' }));
  assert.ok(p.canViewPost(null, post));
});

test('a hidden post is for moderators and its author', () => {
  const hidden = { ...post, hidden_at: 1 };
  assert.equal(p.canViewPost(null, hidden), false);
  assert.equal(p.canViewPost({ id: 'x', role: 'user' }, hidden), false);
  assert.ok(p.canViewPost(user, hidden));
  assert.ok(p.canViewPost(contributor, hidden));
});

test('contributors moderate, but only developers block, give roles and delete for good', () => {
  assert.equal(p.canModerate(user), false);
  assert.ok(p.canModerate(contributor));
  assert.ok(p.canModerate(developer));
  assert.equal(p.canAdminister(contributor), false);
  assert.ok(p.canAdminister(developer));
  assert.equal(p.canDeletePost(contributor, post), false);
  assert.ok(p.canDeletePost(developer, post));
  assert.ok(p.canDeletePost(user, post), 'authors delete their own posts');
});

test('a blocked account cannot write, whatever its role', () => {
  assert.equal(p.canWrite(blocked), false);
  assert.equal(p.canModerate(blocked), false);
  assert.equal(p.canVote(blocked, post), false);
  assert.equal(p.canComment(blocked, post), false);
});

test('authors edit for 24 hours', () => {
  assert.ok(p.canEditPost(user, post));
  assert.equal(p.canEditPost(user, { ...post, created_at: Date.now() - 25 * 3600_000 }), false);
  assert.equal(p.canEditPost(contributor, post), false);
});

test('visitors cannot vote or comment', () => {
  assert.equal(p.canVote(null, post), false);
  assert.equal(p.canComment(null, post), false);
});
