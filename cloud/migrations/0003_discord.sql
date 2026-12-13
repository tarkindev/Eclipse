-- Eclipse in Discord: the /eclipse command, used from a person's own Discord
-- account in any server or chat.

-- Something asked for from Discord, until it has been posted or 20 minutes
-- have passed. An open Eclipse draws its card; the site keeps the picture
-- only between the preview and the post.
CREATE TABLE discord_asks (
  id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  kind TEXT NOT NULL,                     -- album, taste, map, match or playing
  opts TEXT NOT NULL,                     -- what it is about, as JSON
  app TEXT NOT NULL,                      -- the Discord application it came through
  token TEXT NOT NULL,                    -- Discord's own token for answering this one command (good for 15 minutes)
  state TEXT NOT NULL DEFAULT 'waiting',  -- waiting, drawing (a device took it), shown (the preview is up), posting
  device TEXT NOT NULL DEFAULT '',        -- the device drawing it
  message TEXT NOT NULL DEFAULT '',       -- the words that go with it, as Discord takes them (JSON)
  file_name TEXT NOT NULL DEFAULT '',
  file_type TEXT NOT NULL DEFAULT '',
  bytes BLOB,                             -- the card, or a song's picture
  created_at INTEGER NOT NULL
);
CREATE INDEX discord_asks_waiting ON discord_asks (account, state);

-- The devices that are open and drawing cards for Discord, by when each last asked.
CREATE TABLE discord_open (
  account TEXT NOT NULL,
  device TEXT NOT NULL,
  t INTEGER NOT NULL,
  PRIMARY KEY (account, device)
) WITHOUT ROWID;

-- What the site knows about itself: whether its Discord command is registered, and when Discord last reached it.
CREATE TABLE site (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
) WITHOUT ROWID;

-- When this person first added Eclipse to Discord or used its command (0: never). Their devices only wait on Discord after that.
ALTER TABLE accounts ADD COLUMN discord_at INTEGER NOT NULL DEFAULT 0;
