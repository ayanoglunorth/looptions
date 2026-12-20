-- Translation cache and character counters. No user id, IP or per-request timestamp is stored.
CREATE TABLE IF NOT EXISTS translations (
  from_lang TEXT NOT NULL,
  to_lang   TEXT NOT NULL,
  text_key  TEXT NOT NULL,   -- the word, lower-cased
  result    TEXT NOT NULL,
  PRIMARY KEY (from_lang, to_lang, text_key)
);
-- period is 'm:YYYY-MM' for the month and 'd:YYYY-MM-DD' for the day.
CREATE TABLE IF NOT EXISTS usage (
  period TEXT PRIMARY KEY,
  chars  INTEGER NOT NULL DEFAULT 0
);

-- Optional Google sign-in and cloud sync (only created when a user opts in).
CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY, -- Google 'sub'
  email      TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_states (
  state      TEXT PRIMARY KEY,
  token      TEXT,
  email      TEXT,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS user_data (
  user_id    TEXT PRIMARY KEY,
  words_json TEXT NOT NULL DEFAULT '[]',
  vocab_json TEXT NOT NULL DEFAULT '{}',
  prefs_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL
);
