-- Friends, and what each person is playing right now.

-- A friendship is two rows, one each way, so "my friends" is one lookup.
CREATE TABLE friends (
  account TEXT NOT NULL,
  friend TEXT NOT NULL,
  since INTEGER NOT NULL,
  PRIMARY KEY (account, friend)
) WITHOUT ROWID;

-- A person's friend link: whoever opens it, signed in, becomes their friend.
-- One at a time; making a new one ends the old.
CREATE TABLE friend_links (
  code TEXT PRIMARY KEY,
  account TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

-- What a device says is playing on it. Shown on the person's other devices,
-- and to their friends while they share it.
CREATE TABLE playing (
  account TEXT NOT NULL,
  device TEXT NOT NULL,
  t INTEGER NOT NULL,                     -- when it was last said
  v TEXT NOT NULL,                        -- the song, as JSON
  art_key TEXT NOT NULL DEFAULT '',       -- names the song's picture, so it is sent and fetched once a song
  art BLOB,
  PRIMARY KEY (account, device)
) WITHOUT ROWID;

-- Whether friends see what this person is playing. It starts on.
ALTER TABLE accounts ADD COLUMN share_playing INTEGER NOT NULL DEFAULT 1;
