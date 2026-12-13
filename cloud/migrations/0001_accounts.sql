-- Eclipse's accounts and what syncs between a person's devices.

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  picture TEXT NOT NULL DEFAULT '',
  owner INTEGER NOT NULL DEFAULT 0,       -- the first account: the one that can invite
  rev INTEGER NOT NULL DEFAULT 0,         -- counts this account's changes; a device asks for what's after the one it has
  created_at INTEGER NOT NULL
);

-- A Discord or Google sign-in, and the account it opens. One account can have both.
CREATE TABLE identities (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  account TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  added_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX identities_account ON identities (account);

-- A signed-in device. Only the hash of its token is kept.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  device TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_account ON sessions (account);

-- A sign-in under way: between leaving for Discord or Google and coming back.
CREATE TABLE pending (
  state_hash TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  invite TEXT NOT NULL DEFAULT '',
  app TEXT NOT NULL DEFAULT '',           -- the Windows app's address on its own computer, when it is the one signing in
  challenge TEXT NOT NULL DEFAULT '',
  app_state TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',          -- the account a second sign-in is being added to
  expires_at INTEGER NOT NULL
);

-- A one-time code the Windows app trades for its token.
CREATE TABLE grants (
  code_hash TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE invites (
  code TEXT PRIMARY KEY,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  used_by TEXT,
  used_at INTEGER
);

-- What syncs, in parts: an album's rating is one part, its review another.
-- Of two changes to the same part, the later one (`t`) is kept.
CREATE TABLE items (
  account TEXT NOT NULL,
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  part TEXT NOT NULL,
  t INTEGER NOT NULL,
  v TEXT NOT NULL,
  rev INTEGER NOT NULL,
  PRIMARY KEY (account, kind, id, part)
) WITHOUT ROWID;
CREATE INDEX items_rev ON items (account, rev);

-- Pictures a person added as covers.
CREATE TABLE covers (
  account TEXT NOT NULL,
  name TEXT NOT NULL,
  bytes BLOB NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (account, name)
);
