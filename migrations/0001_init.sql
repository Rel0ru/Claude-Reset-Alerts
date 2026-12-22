-- One row per place we watch. last_ok IS NULL means the source has never been read, so its backlog is a baseline.
CREATE TABLE sources (
  name TEXT PRIMARY KEY,
  last_ok INTEGER,
  failing_since INTEGER,
  last_error TEXT,
  failure_alerted INTEGER NOT NULL DEFAULT 0
) STRICT;

-- Every announcement ever seen. The primary key is what stops an announcement being read twice.
CREATE TABLE items (
  source TEXT NOT NULL,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  body TEXT,
  status TEXT NOT NULL CHECK (status IN ('baseline', 'pending', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  first_seen INTEGER NOT NULL,
  PRIMARY KEY (source, key)
) STRICT, WITHOUT ROWID;
CREATE INDEX items_pending ON items (first_seen) WHERE status = 'pending';

-- Last text of help-center articles whose edits matter.
CREATE TABLE pages (
  url TEXT PRIMARY KEY,
  body TEXT NOT NULL
) STRICT;

CREATE TABLE offers (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('reset', 'extra_usage', 'model_access', 'credit', 'other')),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  how TEXT,
  claim INTEGER NOT NULL CHECK (claim IN (0, 1)),
  pro_confirmed INTEGER NOT NULL CHECK (pro_confirmed IN (0, 1)),
  url TEXT NOT NULL,
  source TEXT NOT NULL,
  ends_at INTEGER,
  found_at INTEGER NOT NULL,
  reminded_at INTEGER
) STRICT;

-- Outbox: written in the same batch as the state change it reports, sent afterwards, retried until sent.
CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  imessage_only INTEGER NOT NULL DEFAULT 0 CHECK (imessage_only IN (0, 1)),
  email_at INTEGER,
  imessage_at INTEGER,
  imessage_error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
) STRICT;
