-- NepTune Feedback: the whole schema. Applied with
--   npx wrangler d1 execute neptune-feedback --remote --file schema.sql
-- Every statement is idempotent, so running it again is harmless.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'contributor', 'developer')),
  -- Where the role came from: set by hand, automatically (bootstrap list or the GitHub
  -- repository, both 'bootstrap'), or (later) the Discord bot.
  role_source TEXT NOT NULL DEFAULT 'manual' CHECK (role_source IN ('manual', 'bootstrap', 'discord')),
  -- The role other people see, when it differs from the one that decides permissions
  -- (a developer who appears as a contributor). NULL shows the real role.
  shown_role TEXT CHECK (shown_role IN ('user', 'contributor', 'developer')),
  blocked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS identities (
  provider TEXT NOT NULL CHECK (provider IN ('discord', 'github', 'dev')),
  provider_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  handle TEXT,
  PRIMARY KEY (provider, provider_id)
);
CREATE INDEX IF NOT EXISTS identities_user ON identities(user_id);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

-- A sign-in on its way through Discord or GitHub: the state the provider sends back.
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  -- Set when an already signed-in user connects a second provider.
  link_user_id TEXT,
  return_to TEXT,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('bug', 'suggestion')),
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  category_other TEXT,
  platforms TEXT NOT NULL,          -- JSON array of platform ids
  fields TEXT NOT NULL,             -- JSON: the form's answers
  visibility TEXT NOT NULL CHECK (visibility IN ('public', 'unlisted')),
  hidden_at INTEGER,
  status TEXT NOT NULL,
  fixed_in TEXT,
  duplicate_of TEXT,
  author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  score INTEGER NOT NULL DEFAULT 0,
  -- score plus the scores of posts marked as its duplicates; what "Top" sorts by.
  rank_score INTEGER NOT NULL DEFAULT 0,
  closed_at INTEGER,
  comment_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  last_activity_at INTEGER NOT NULL
);
-- One index per sort order, so a page of the list reads about as many rows as it shows.
CREATE INDEX IF NOT EXISTS posts_top ON posts(visibility, rank_score DESC, last_activity_at DESC);
CREATE INDEX IF NOT EXISTS posts_new ON posts(visibility, created_at DESC);
CREATE INDEX IF NOT EXISTS posts_updated ON posts(visibility, last_activity_at DESC);
CREATE INDEX IF NOT EXISTS posts_closed ON posts(closed_at);
CREATE INDEX IF NOT EXISTS posts_author ON posts(author_id);
CREATE INDEX IF NOT EXISTS posts_duplicate ON posts(duplicate_of);

CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(id UNINDEXED, title, body, tokenize = 'unicode61 remove_diacritics 2');

CREATE TABLE IF NOT EXISTS votes (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  value INTEGER NOT NULL CHECK (value IN (-1, 1)),
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  hidden_at INTEGER,
  created_at INTEGER NOT NULL,
  edited_at INTEGER
);
CREATE INDEX IF NOT EXISTS comments_post ON comments(post_id, created_at);

-- What a post or comment said before each edit; contributors see it.
CREATE TABLE IF NOT EXISTS edits (
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  before TEXT NOT NULL,
  editor_id TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS edits_target ON edits(target_type, target_id);

CREATE TABLE IF NOT EXISTS status_changes (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  note TEXT,
  version TEXT,
  user_id TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS status_changes_post ON status_changes(post_id, at);

CREATE TABLE IF NOT EXISTS pull_requests (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  added_by TEXT,
  at INTEGER NOT NULL,
  -- Last state read from GitHub, so it is asked at most every 10 minutes.
  state TEXT,
  title TEXT,
  checked_at INTEGER,
  PRIMARY KEY (post_id, url)
);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  post_id TEXT REFERENCES posts(id) ON DELETE CASCADE,
  comment_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
  field TEXT,                         -- the form field it belongs to (files or log)
  r2_key TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  uploader_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS attachments_post ON attachments(post_id);
CREATE INDEX IF NOT EXISTS attachments_comment ON attachments(comment_id);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('post', 'comment')),
  target_id TEXT NOT NULL,
  post_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_by TEXT,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS reports_open ON reports(resolved_at, created_at);

-- Who follows a post: a signed-in user, or a browser's push endpoint (anonymous authors too).
CREATE TABLE IF NOT EXISTS follows (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (post_id, user_id)
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT NOT NULL,
  post_id TEXT,                       -- set for an anonymous author's subscription to one post
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (endpoint, post_id, user_id)
);
CREATE INDEX IF NOT EXISTS push_user ON push_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS push_post ON push_subscriptions(post_id);

-- Push messages waiting to be sent, a few per request.
CREATE TABLE IF NOT EXISTS push_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  message TEXT NOT NULL,
  at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  read_at INTEGER,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, at);

CREATE TABLE IF NOT EXISTS config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_counters (
  key TEXT NOT NULL,
  hour INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (key, hour)
);

-- R2 operations per calendar month (UTC), counted before each one, so the site stops
-- itself before the free plan's limits instead of running into paid usage.
CREATE TABLE IF NOT EXISTS usage_month (
  key TEXT NOT NULL,
  month TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (key, month)
);
