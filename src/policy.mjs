// Who may do what. Every route asks here, so the rules live in one place.
//
// Roles, lowest to highest: anonymous visitor, user, contributor, developer.

import { DAY } from './util.mjs';

export const EDIT_WINDOW_MS = DAY;
const RANK = { user: 1, contributor: 2, developer: 3 };

export const rank = user => (user ? RANK[user.role] || 1 : 0);
export const isContributor = user => rank(user) >= 2;
export const isDeveloper = user => rank(user) >= 3;
export const isBlocked = user => !!user?.blocked_at;
// A signed-in account that is allowed to write: post, comment, vote, report.
export const canWrite = user => !!user && !isBlocked(user);

const isAuthor = (user, item, key = 'author_id') => !!user && !!item?.[key] && item[key] === user.id;

// A post is readable by anyone with its address, unless moderators hid it.
// Public or unlisted only decides whether it shows up in lists and search.
export function canViewPost(user, post) {
  if (!post) return false;
  if (!post.hidden_at) return true;
  return isContributor(user) || isAuthor(user, post);
}

export const canListUnlisted = user => isContributor(user);

export const canEditPost = (user, post, at = Date.now()) =>
  canWrite(user) && isAuthor(user, post) && at - post.created_at < EDIT_WINDOW_MS;

export const canSetVisibility = (user, post) =>
  canWrite(user) && (isAuthor(user, post) || isContributor(user));

// Status, category, pull requests, duplicates, pinning, hiding, reports.
export const canModerate = user => canWrite(user) && isContributor(user);

export const canDeletePost = (user, post) => !!user && (isDeveloper(user) || isAuthor(user, post));

export const canVote = (user, post) => canWrite(user) && canViewPost(user, post) && !post.hidden_at;

export const canComment = (user, post) => canWrite(user) && canViewPost(user, post);

export const canEditComment = (user, comment, at = Date.now()) =>
  canWrite(user) && isAuthor(user, comment, 'user_id') && at - comment.created_at < EDIT_WINDOW_MS;

export const canDeleteComment = (user, comment) => !!user && (isDeveloper(user) || isAuthor(user, comment, 'user_id'));

export const canViewComment = (user, comment) =>
  !comment.hidden_at || isContributor(user) || isAuthor(user, comment, 'user_id');

// Blocking people, giving roles, the site's categories, statuses and forms, the audit log.
export const canAdminister = user => canWrite(user) && isDeveloper(user);

// A file follows what it is attached to. A file not attached yet is only for whoever uploaded it,
// and the upload's id, which only the uploader knows, stands in for an anonymous uploader.
export function canViewAttachment(user, attachment, post, comment) {
  if (!attachment.post_id && !attachment.comment_id) return true;
  if (!canViewPost(user, post)) return false;
  if (comment && !canViewComment(user, comment)) return false;
  return true;
}
