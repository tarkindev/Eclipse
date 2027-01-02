# Eclipse

An app for rating albums and seeing your music taste. It runs on Windows, in a browser, and on a phone's home screen, from the same code, and an account keeps your library the same on all of them.

Home, the Library, the taste map and the taste profile are four views of one space. Your albums are records in it, and they fly to their new places as you go from one to the next. Settings opens from your picture at the top right.

- **Library.** Search any album (MusicBrainz), add it, and rate it from ½ to 5 stars. Write a review, edit its genres, change its cover, see its track list with how often you've played each track, or find it on Spotify.
- **Taste map.** Your taste as gravity. Each genre you love is a black body that bends the space around it, and its albums are records in orbit: the higher you rated one, the closer it circles. Fly into a genre, or open an album to bring it up close with its songs as rings around it.
- **Throw to rate.** Pick up a record and let go of it at a score: on the map its genre opens into ten rings, one for each half star. **Undo** takes it back.
- **Rewind.** Take the map and the taste profile back to an earlier date and watch your taste form, or go through your albums by the year they came out.
- **Lyrics.** The words of whatever is playing, over the whole window, following the song line by line or word by word. See [Lyrics](#lyrics).
- **Routes.** Choose two albums and Eclipse finds a way between them through your own, each close to the last. Put it in Up next and play it.
- **Flying.** Get in a rocket and fly through your map in 3D. Every album is a planet you can land on and walk around.
- **Lists.** An open space to lay albums and songs out on, in your library or not. Put them anywhere, at any size and tilt, as sleeves or records, and write and draw between them. Each list has its own stats, and friends see the ones you share. See [Lists](#lists).
- **Taste profile.** Your albums stacked by score, decade, genre or artist, with your rating habits, favorite genres and top artists. Set your scores against a friend's or an imported profile's: genre match, rating agreement, where you disagree, and their favorites you haven't heard.
- **Bring music in.** Bring in ratings from RateYourMusic, Album of the Year, any spreadsheet, Spotify or Apple Music data exports, or Last.fm. Apple Music's export (from privacy.apple.com) brings in your library's albums, and its play activity feeds play counts and Wrapped, the same as Spotify's streaming history. Export your own taste as a file a friend can import to compare.
- **Share cards.** Turn an album rating, your taste profile, a taste match with a friend, your taste map or one of your lists into an image card, in Story (9:16), Square or Wide sizes, dark or light. Copy it to paste anywhere, or save it as a PNG.
- **Wrapped.** On December 1, your year in albums: a full-window story built from your ratings, your reviews and what you listened to from January to November. Every slide can be shared as an image, and the year leaves tags on the albums it singled out.
- **Playing music.** Drag a record onto the orbit player to play it. Music that's out opens in the service you choose (Spotify, Apple Music, Deezer or YouTube Music); songs you have files for, and unreleased singles from SoundCloud or YouTube, play inside Eclipse. Drop a record on the orbits instead to line it up in Up next.
- **Now playing.** Home shows what's playing as a record with a song on every orbit, whether Eclipse is playing it or another app is (Spotify, a browser, Media Player). A bar along the bottom of the other screens shows the same, with playback controls and a **Rate this album** button.
- **Unreleased singles.** Rate songs that never came out officially (leaks, loosies, demos) from what's playing or from a SoundCloud or YouTube link. Each is a single of its own, marked Unreleased, until it comes out.
- **Albums you create.** Make an album MusicBrainz doesn't have the way you do: an unreleased album, a deluxe edition, a compilation, a mixtape. You choose its title, cover and songs, and rate it like any other.
- **Music files.** Add music files from your computer: Eclipse reads their tags, looks them up, and adds what's out as its real release and what isn't as an unreleased single or as your files name it. It remembers where the files are, so those songs play in Eclipse.
- **Discord status.** Optionally show what you're listening to, with your rating of the album, or what you're doing in Eclipse on your Discord profile.
- **Eclipse in Discord.** With an account, add Eclipse to your own Discord account and share from any server or chat with `/eclipse`: an album rating, your taste profile or map, a taste match with a friend, one of your lists, or what you're playing. You see each card first; nothing is posted until you press Post.
- **Friends.** With an account, friends see each other's albums and ratings, kept up to date, and the song each has on. Zoom out past your map and each friend is a small system of their own, closer the better your genres match. Visit one, or bring them closer to see their albums among yours.

Built with Electron and plain HTML, CSS and JavaScript.

## Install

Download **Eclipse-Setup-<version>.exe** from the [latest release](https://github.com/tarkindev/Eclipse/releases/latest) and run it. (A release without one says in its notes which installer to get.) It installs for your user only (no admin prompt) and adds Eclipse to the Start menu. After that, Eclipse keeps itself up to date (see [Updates](#updates)).

The installer isn't code-signed, so Windows SmartScreen may say it's from an unknown publisher. Click **More info → Run anyway**.

Requires Windows 10 (1809 or later) or Windows 11, with Windows PowerShell 5.1 (included with Windows).

## Run from source

Needs Node.js 20+ and npm.

```powershell
npm install
npm start
```

Rating, the map and every file import work without any keys or accounts. `config.local.json` (copy it from `config.example.json`) is only needed for a Last.fm import, the Discord status, a Spotify sync Client ID or custom media shortcuts. The Discord application and the Spotify Client ID can also be set in the app. Running from source, it goes in the project folder. In the installed app it goes in `%APPDATA%\eclipse\config.local.json`; Settings shows the path.

## The web app

Eclipse also runs in a browser, from the same code: `src/renderer` is the window in both, `src/core` is Eclipse itself in both, and `web/` is to a browser what `src/main` is to Windows. It is the whole app in a desktop browser or on a phone, with accounts, sync and friends when it's served by Eclipse's site (see [Accounts and sync](#accounts-and-sync)).

```powershell
npm run web
```

That builds it into `out/web` and serves it at http://127.0.0.1:4174, rebuilding when a source file changes and the page is reloaded. `npm run build:web` builds it as it is deployed. `node web/serve.js --worker` serves it kept on the device, as the deployed site is (see below); then a reload shows a new build only after the browser has fetched it, so leave it off while changing things.

What is different in a browser:

- **Your library is kept in the browser**, on that device (IndexedDB), with covers you add and the play log beside it. Clearing the site's data removes it. One tab has the library at a time; a second tab waits.
- **Music files are copied into the browser** when the library remembers them, since a page can't go back to a file on disk. Nothing is uploaded.
- **A page can't see what other apps are playing**, so by itself Home and the strip show only what Eclipse plays itself, the play log holds only that, and a record opened in Spotify or another service isn't followed. Two things fill that in, to look at only (pausing and skipping stay with the device that's playing): with **Spotify sync** connected, Eclipse shows what your Spotify account is playing right now, on any device; and signed in to an account, it shows what your other devices are playing, the Windows app included (see [Friends](#friends)). Neither is added to the play log from here: the device that plays a song logs it, and Spotify sync brings Spotify's plays.
- **No Discord status or keyboard shortcuts**: those belong to the Windows app.
- **Some sites don't answer pages directly** (Deezer's API, Spotify's and Bandcamp's pages, short links), so those requests go through Eclipse's own proxy, `/proxy`. It only reads, only from the sites Eclipse uses plus pictures from anywhere, and sends no cookies or sign-ins.
- **The Last.fm API key and the Spotify Client ID are typed into Settings** and kept in that browser; there is no `config.local.json`. Spotify sync signs in through a small window, and the app's redirect URI is the site's `/callback.html`, which Settings shows in full.
- **A link the browser won't open by itself** (it only opens new tabs right after a click) shows as a notice with the link to click.

### On a phone

Below 700 pixels wide the same page becomes a phone app (`src/renderer/phone.css`): the sections are tabs along the bottom, what's playing is a strip above them, search stays at the top, and the album panel and every sheet cover the screen.

- **Tap** a record to open its panel, which has **Play** and **Play next**. **Press and hold** a record to lift it, then drop it on the player or at a score, as you'd drag it with a mouse: on the record to play now, on its orbit to play next. A finger that moves before the record lifts is scrolling.
- **The taste map** moves under one finger and zooms under two. **Friends** lists who's around your map, so you can go straight to one.
- **The space rests.** It moves while you touch it or something changes, and a moment later it stops drawing, to spare the battery. While music plays, the moon on Home steps on once a second. Tablets do the same.
- **Share cards** go to the phone's own share sheet (**Share…**), where the browser offers one, as well as Copy and Save.
- **The lock screen and a headset's buttons** play, pause and skip the music files Eclipse is playing.
- Music is chosen as files; a phone's browser can't hand over a whole folder.

### On the home screen, and offline

The site can be installed: in Chrome or Edge from the browser's menu (**Install app** or **Add to Home screen**), on an iPhone from Safari's Share menu (**Add to Home Screen**). Settings says which, on a device that hasn't done it. Installed, Eclipse opens from its own icon without the browser around it. On an iPhone that is also what keeps your library: Safari can clear what a site has saved after a week without a visit, but not for an app on the home screen.

The deployed site keeps itself on the device (a service worker, `web/worker.js`), so Eclipse opens with no connection: the app's own files, your library (which was on the device anyway) and the covers it has shown, from the sites that let a page keep their pictures. Searching, adding from a link and looking up genres need a connection.

A newer version downloads in the background and replaces the copy on the device. The page that's open loads again as the new version when that interrupts nothing: not while music is playing, a sheet or an album panel is open, or you're typing. Until then the title bar says **A newer Eclipse is ready** with **Reload**.

## Accounts and sync

An Eclipse account keeps your library the same on every device you sign in on: the Windows app, the website, the app on your phone's home screen. It is optional. Without one, Eclipse works as it always has and everything stays on the device.

You sign in with Discord or Google, from **Your account** at the top of Settings. Eclipse asks them only who you are (a name and a picture); it never sees a password, and it doesn't ask for or keep an email address. The Windows app signs in through your browser and Windows keeps its sign-in encrypted (`account.bin`); the website keeps its sign-in in a cookie the page's scripts can't read.

**What syncs:** albums with their ratings, reviews, genres, track lists, song ratings and covers (pictures you added included); lists; saved profiles; the play log; imported Spotify and Apple Music history and plays from Spotify sync; each Wrapped that's out, whether you've opened it, and the ones you've hidden; and which cover source you use. **What stays on each device:** music files and where they are (nothing of them is uploaded), the Spotify and Last.fm sign-ins and keys, the Discord status, volume, and the rest of the preferences.

**How it works.** Every device keeps its whole library and works offline; changes go up a few seconds after you make them and other devices' changes come down when Eclipse starts, every few minutes while it's open, and when you come back to it. When two devices changed the same thing, the newer change wins, part by part: a rating changed on your phone and a review written on your computer are both kept, because they are different parts of the album. Removing an album wins over older changes to it; rate or review it after the removal and it stays. The same album added on two devices becomes one. A play two devices both heard counts once. Clearing the play log or imported history clears it everywhere.

**Signing in where there's already a library.** If the device has a library that isn't your account's, Eclipse asks before it touches anything: **Combine them**, **Use my account's library** (what's on the device is removed), or **Sign out**. A device whose library simply hasn't been in any account yet, signing in to an account with nothing in it, just uploads.

**Signing out** asks whether the library stays on the device (**Keep it on this device**) or goes (**Remove it from this device**, for a device that isn't yours). It stays in your account either way. **Delete account** removes everything the site holds for you; what's on the device stays.

**Invites.** Only people you invite can make an account. The first account made on a site runs it: that's you. **Invite a friend** in Your account makes a link that lets one person sign up; the list shows who joined with each. Friends can't invite. Whoever joins with your invite is your friend from the start (see [Friends](#friends)).

### Running the site on this computer

```powershell
npm run cloud
```

That builds the web app and runs the whole site, accounts and sync included, at http://127.0.0.1:8787 with Cloudflare's own tool (`wrangler`), with its database kept in `.wrangler/`. Nothing reaches Cloudflare and no Cloudflare account is needed. A file named `.dev.vars` (never committed) holds what the site is told on this computer; with `DEV_SIGNIN=1` in it, **Sign in with a test sign-in** appears, which needs no Discord or Google and only works on this computer. Open http://localhost:8787 beside it and you have two devices. To point the Windows app at it:

```powershell
$env:ECLIPSE_SITE = "http://127.0.0.1:8787"; npm start
```

### Putting the site online

The site is one Cloudflare Worker (`cloud/`) that serves the web app, runs the accounts and keeps everything in a D1 database. All of it fits Cloudflare's free plan. You do these steps yourself, once; the secrets are typed straight into Cloudflare's tool and are never in the project.

1. Make a free account at [cloudflare.com](https://dash.cloudflare.com/sign-up), then sign the tool in: `npx wrangler login`.
2. Make the database: `npx wrangler d1 create eclipse`. It prints a `database_id`; put it in `wrangler.jsonc` as `"database_id": "..."` beside `"database_name"`. Then make its tables: `npx wrangler d1 migrations apply eclipse --remote`.
3. Build and deploy: `npm run build:web`, then `npx wrangler deploy`. It prints the site's address, `https://eclipse.<your-name>.workers.dev`.
4. **Discord:** at [discord.com/developers/applications](https://discord.com/developers/applications) make an application; under OAuth2 add the redirect `https://<site>/api/auth/callback/discord`; note its Client ID and Client Secret.
5. **Google:** at [console.cloud.google.com](https://console.cloud.google.com/) make a project; set up the OAuth consent screen for external users and publish it (Eclipse asks only for the basic `openid` and `profile`, which need no review; left in testing, only test users you list can sign in); then create an OAuth client ID of type Web application with the redirect `https://<site>/api/auth/callback/google`; note its Client ID and Client Secret.
6. Give the site the four values, one command each; each asks you to paste the value: `npx wrangler secret put DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. Either service can be left out; its button then doesn't appear.
7. Open the site and sign in. The first account is the owner.
8. For the Windows app, put the site's address in `src/site.json` as `"site"`, and publish a release: it reaches installed copies as an ordinary code update. With it empty, the Windows app has no accounts.
9. If you use Spotify sync on the site, add `https://<site>/callback.html` to your Spotify app's redirect URIs.
10. For the `/eclipse` command in Discord, see [Eclipse in Discord](#eclipse-in-discord): the application's Public Key goes in `wrangler.jsonc`, and two steps in the app finish it.

## Friends

People with an account on the same Eclipse site can be friends. A friend is a profile to compare with, like one you imported, that keeps itself up to date.

**Becoming friends.** Under **Settings → Account and friends → Friends**, **Make a friend link** and send it. Anyone with an account who opens it is asked **Be friends?**, and with a yes you are, both ways; opened signed out, the link waits until they've signed in. In the Windows app, paste a friend's link into the box on the same card. A link works for as many people as you send it to, until you make a **New link** or **Turn off** the one you have. Someone who signed up with your invite is your friend already. Either of you can **Remove** the other, which ends it for both. (Up to 100 friends.)

**What friends see of you:** your albums with their ratings and genres and the cover Eclipse found for each, the lists you've shared, and the song you have on. **What they never see:** a list you haven't shared (not even that there is one), your reviews, song ratings, track lists, listening history and Wrapped, pictures you added as covers, and anything of your account. The site sends a friend only those parts (`cloud/friends.mjs`); the rest never leaves your account.

**Where friends show:**

- **Taste map:** zoom out past your own genres, or press **Friends**, and each friend is a small system of their own, beside the profiles you imported. The better your genres match, the closer they sit. One with a song on is lit, with a moon going round. Click one to go there: up to 48 of their highest rated albums circle them, best closest in, the ones you share ringed in white. **Bring closer** puts all their albums among yours, and **Send back out** returns them. Eight people fit, friends first; the rest are in the list on the left, and picking one gives them a place.
- **Taste profile:** each is in the **Compare with** list, which sets your scores against theirs, and can go on a taste match card.
- **The album panel** shows what your friends gave the album you're looking at.
- **Lists** shows the lists each friend shares under your own, to open, count and copy.
- **Home** has a **Friends** row once you have one: the song each friend is playing, or what they rated last, and their latest ratings. Click a cover to see the album, or a friend to look through all of their albums.
- **A friend's albums** (from Home, or **Albums** on the Friends card) list what they've rated, best first, with **Add** beside the ones you don't have; an album added that way arrives unrated.

**What's playing.** While you're signed in, each device tells your account what it is playing: Eclipse's own playback, or (in the Windows app) what Windows' media controls report from other apps. Your other devices show it on Home as if it were playing there, without controls: on the website and your phone that is how you see what your PC is playing. Friends see it too, on Home and on the Friends card, while **Friends see what I'm playing** in Your account is on (it starts on); switch it off and only your own devices do. Friends see a song only while it plays, and only the song: not where in it you are, nor on which device. And only when Eclipse can tell it is music: Eclipse plays it, Spotify says so, it names an album, or it's in your library. A video playing in a browser shows on your own devices, not to friends. Its picture is the album's cover when the library has one any device can load, and otherwise a small copy of the one your player shows.

Eclipse asks the site every few seconds while its window is in front (less often in the Windows app, and not at all from a page that's in the background), so a friend's new rating or song shows within about half a minute. A friend's albums are kept on the device (`friends.json`), so they show at once and offline.

## Updates

Eclipse checks for updates when it starts and every 4 hours, and downloads them in the background. When one is ready, the title bar shows **Restart**. Click it, or just close Eclipse: the update applies next time. The version and a **Check for updates** button are at the bottom of Settings.

There are two kinds of update:

- **Code updates**: changes to the app itself (anything in `src/`). A small bundle (under 1 MB) is downloaded to `%APPDATA%\eclipse\code\<version>` and used from the next launch. The exe isn't rebuilt or reinstalled.
- **Installer updates**: changes to what's inside the exe: the Electron version, npm dependencies, `shell/`, the build settings in `package.json` or the icon. The new installer is downloaded and runs silently when you restart or quit, and keeps your library and shortcuts.

Every release has an `update.json` that lists both. It is signed with an Ed25519 key whose public half is built into the exe, and each download must match the SHA-256 in it. If anything doesn't check out, nothing is installed. If a downloaded code version fails to start twice, or throws while loading, Eclipse goes back to the previous version and won't offer that one again.

### Publishing a release

Updates are published as GitHub Releases on the repo in `package.json` → `eclipse.updates.github` (now `tarkindev/Eclipse`). The repo must be public, so installed copies can download without signing in, and it needs at least one commit pushed.

One-time setup:

1. `npm run keygen` makes the signing key. The private key goes to `%USERPROFILE%\.eclipse-release\update-signing-key.pem`, outside the project. **Back it up somewhere safe and never commit it.** Installed copies accept only updates signed with it. If it's lost, everyone has to reinstall from a new installer by hand. (Already done for this project.)
2. Make a GitHub [fine-grained token](https://github.com/settings/personal-access-tokens/new) for the repo with **Contents: Read and write**.

Each release:

```powershell
npm run release -- --bump patch --notes "What changed"
```

It asks for the token (or uses `GH_TOKEN` if that's set) and checks it before changing anything.

`--bump patch` (or `minor`, `major`) raises the version in `package.json`. `--notes-file <file>` takes the notes from a Markdown file instead of the command line. The script compares what's inside the exe with the last release and builds a new installer only when it changed. Otherwise it publishes just the code bundle. Add `--installer` to force a new installer anyway (installed copies then download and run it), or `--fresh-installer` to add an installer for new downloads only: it has this version's code built in, and installed copies keep their exe and take the small code update.

Other commands:

- `npm run build:win` builds only the installer, in `dist\Eclipse-Setup-<version>.exe`, without publishing anything.
- `npm run release -- --local <folder> --base-url <url>` writes a release to a folder instead of GitHub. Serve the folder at that URL and start a built Eclipse with `ECLIPSE_UPDATE_URL=<url>/update.json` to test updates end to end. Plain http is allowed only when `ECLIPSE_UPDATE_URL` is set.

Changing `eclipse.updates.github` changes what's built into the exe, so copies that are already installed keep checking the old repo until they get one installer update from it.

## Where your data lives

Your library is one JSON file at `%APPDATA%\eclipse\library.json`. It's saved as you go and never leaves your computer. In the same folder:

- `prefs.json`: preferences such as the Discord status switches, the cover source, whether the play log is on, and the service and volume music plays at.
- `covers`: covers you added from your computer.
- `discord-covers.json`: the public links of those covers, once uploaded for the Discord status.
- `lyrics.json`: lyrics you wrote, pasted or timed, and the version and timing you chose for a song (see [Lyrics](#lyrics)).
- `plays.jsonl`: the play log, one line per play (see [Listening history](#listening-history)).
- `history.json`: Spotify and Apple Music history you imported.
- `spotify-sync.json` and `spotify-token.bin`: plays from Spotify sync, and its encrypted sign-in, when you've connected it.
- `account.json`, `account.bin`, `sync.json` and `devices.json`, when you've signed in to an account: who is signed in, the encrypted sign-in, what has and hasn't synced yet, and the play logs of your other devices (see [Accounts and sync](#accounts-and-sync)).
- `friends.json`, when you're signed in and have friends: their names and the albums, ratings, genres and lists they share with you (see [Friends](#friends)).
- `wrapped.json`: each year's Wrapped once it's out, whether you've opened it, and what Eclipse looked up for albums on its slides that aren't in your library.
 Settings shows the exact path. To move to another computer, export your profile and import it there with **Add to my library**. Profile files hold ratings and genres but not reviews.

## Ratings and genres

Ratings are stored on a 1–10 scale and shown as half stars. In the album panel, click a star (click the left half for a half star), or use the arrow keys. Press 0–5 for whole stars and Delete to clear.

You can also throw a record at a score. Pick it up and, on the map, its genre opens into ten rings, one for each half star: the ring under it names the score, and albums you already gave it light up to compare against. In the Library a rail of scores appears beside the covers (sorted by rating, the shelves themselves take it), and in the taste profile the stacks do. Let go to rate; **Undo** shows for a few seconds after. **Esc**, or letting go anywhere else, puts the record back.

Genres come from [MusicBrainz](https://musicbrainz.org)'s curated genre list. When the album has none, its artist's genres are used. Albums added by import are tagged in the background. The title bar shows how many are left. MusicBrainz allows one request per second and tagging an album takes two, so 500 imported albums take about 15–25 minutes. You can keep using the app meanwhile. Albums that MusicBrainz can't match stay in your library without genres and sit apart on the map, under **Adrift**. Add genres yourself in the album panel, or click **Re-tag**.

## Playing music

Eclipse plays your library three ways, depending on what a record is:

- **Music that's out** opens in the service you choose under **Settings → Playing music**: Spotify (the default), Apple Music, Deezer or YouTube Music. Eclipse opens the album, or the one song, in that app or its web player, then follows it through Windows media controls like anything else you play. With [Spotify sync](#listening-history) connected, Eclipse finds the exact album on Spotify; otherwise it uses the link MusicBrainz has for the release, and a search when there is none. Some apps open the album without starting it: press play there.
- **Songs you have files for** play inside Eclipse, from the files where they are. Files are remembered when you add them with **Add files**, from the **Files** tab when creating an album, or with **Choose files** under **Plays from** in an album's panel. An album that's out plays from your files when Eclipse has at least half its songs; otherwise the whole album goes to your service. MP3, FLAC, M4A (AAC), Ogg, Opus and WAV play. WMA, AIFF and Apple Lossless files can be added but not played.
- **An unreleased single from a link** plays from its SoundCloud or YouTube page, in that site's own embedded player on Home, driven by Eclipse's controls. It keeps playing when you go to another screen. An upload that refuses to play inside other apps opens in your browser instead. Give any unreleased single a link, or a file, under **Plays from** in its panel.

A song with neither a file nor a link has nothing to play from; Eclipse says so and opens its panel.

**Dragging.** Pick up any record: a cover in the Library, on Home, in the lists of what's left to rate, the cover in an album's panel, or one song from a panel's track list.

- On Home, the orbit system is the player. Drop on the record in the middle to play it now. Drop anywhere from there out to the rim, or on the Up next list, to play it next.
- On the other screens, the strip at the bottom rises into a small player while you hold a record: its record plays now, its orbits play next.

**Esc** puts the record back. Without dragging, an album's panel has **Play** and **Play next**, and each track's number plays the album from that song.

**Up next** is the list at the top of Home's side column, and a count on the strip. Eclipse works through it as each record ends, whichever way that record plays; a record handed to another app counts as ended when its last song plays out. If you put something else on in that app midway, Up next waits. The list lasts until you close Eclipse.

**Controls.** Play, pause, next and previous work on whatever is on, from Home, the strip and the [global shortcuts](#keyboard-shortcuts). For music Eclipse plays itself there is also a volume slider, and you can drag the moon along its orbit to move through the song. Starting a record in Eclipse pauses the app that was playing, and Eclipse stops its own music when you start something in another app.

What Eclipse plays is logged in your [listening history](#listening-history) like any other play. The embedded player talks to youtube-nocookie.com or soundcloud.com while a single plays from there; file paths stay in your library file and are never part of a shared profile.

## Lyrics

**Lyrics** on the strip or on Home opens the words of the song that's playing, from any section and on a phone. Pick a song's ring in an album's panel for **Lyrics** of that one, playing or not.

Eclipse looks in these places, in this order:

1. Words you wrote, pasted or timed yourself. These always win.
2. The lyrics in your music file's own tags (MP3, WAV, AIFF, FLAC, Ogg, Opus and M4A).
3. An `.lrc` file beside your music file, with the same name. In the web app only files you added are there to read, so this is for Windows.
4. [LRCLIB](https://lrclib.net), a free, open library of lyrics, most of them timed.
5. [lyrics.ovh](https://lyrics.ovh), for plain words when nothing else has any.

After your own, the first that's timed to this recording is shown, or else the first with any words. A version timed to a recording of another length is shown without following the song. LRCLIB also says when a song is instrumental.

- **Following.** The words run around the edge of a record. A point of light, in a color from the album cover, breaks over the edge above the word being sung when the timings go that far; otherwise the edge over the line lights up. Lines already sung are pressed into the grooves, and the view steps back to the whole record when nobody sings for a while. When Eclipse is the one playing, click a line to go there. Scroll or use the arrow keys to read ahead; **Back to the song** catches up.
- **Reading.** Words that can't follow the song (not timed, timed to another recording, or of a song that isn't playing) are a plain page beside the record.
- **Earlier** and **Later** move the timings by a quarter of a second, and Eclipse remembers it for that song.
- **Other versions** lists everything every source has. The one you pick is kept for that song.
- **Edit** changes the words, and **Open a file** brings in an `.lrc` or `.txt`. Times like `[01:23.45]` in front of a line are kept.
- **Time them** times the words by tapping along: play the song and press Space (or tap the button on a phone) as each line starts. Backspace takes the last one back.

Nothing is asked of LRCLIB or lyrics.ovh until you open a song's lyrics, and then only for its title, artist, album and length. What they answer is remembered until Eclipse closes and never saved. Your own words stay on this device: they don't sync.

## Unreleased singles

A song that never came out officially isn't on MusicBrainz or the streaming services, so search can't find it. Add it one of two ways:

- **From what's playing.** On Home, a track that names no album (a video in a browser tab, a file without tags) has a **Rate this song** button; the strip at the bottom of the other screens has one too. A track that does name an album has **It's an unreleased song** next to the album button.
- **From a link.** Paste a SoundCloud or YouTube link to a song into the search box. If MusicBrainz lists the song, its single and album are offered first, as with any song link, and the song as an unreleased single after them.

Either way, Eclipse first shows its reading of the song and the artist for you to check. A video's title is often "Artist - Song (Unreleased) [prod. X]" and its artist the channel that posted it; Eclipse strips the usual additions and keeps version marks such as "(OG)" or "(V2)".

An unreleased single is a library entry like any single, marked **Unreleased** on its cover and in its panel: its own stars and review, a 1–10 score for the song, and a place in your taste profile, the map and Wrapped. Type "unreleased" in the search box to list them. A few things work differently:

- **Genres** are its artist's on MusicBrainz, since the song has none of its own.
- **Cover.** It keeps the picture it came with (the link's, or the player's). The automatic cover finder leaves it alone; change it in the cover picker as usual.
- **Plays.** The play log normally skips tracks with no album name. An unreleased single in your library is the exception: Eclipse remembers what the player called it and logs its plays under the name you gave it. Plays count from when you add it.
- **It's out now.** When the song is released, click **It's out now** in its panel. Eclipse looks for the release on MusicBrainz. **Use this release** turns the entry into the official single: your rating, review and score stay, and its year, cover, genres and track list come in. If the song came out on an album instead, you can add the album; the single's rating shows as that track's score until you score the track yourself. **Just unmark it** only drops the mark. Adding the official single from search does the same as **Use this release**.

## Albums you create

**Create album** in the Library makes an album of your own, for music the catalogs don't list the way you have it: an album that hasn't come out, a deluxe edition, a compilation, an EP, a mixtape, a live album, demos, remixes, a soundtrack, or a kind you name yourself. You give it a title, an artist, optionally a year and a cover (choose, drop or paste a picture), and its track list. Tick **Not out yet** for an unreleased album.

Tracks can be typed in (Enter adds the next one, drag or Alt+↑/↓ reorders), and the right side of the sheet adds them from four places:

- **Library.** Songs you already have: your singles, unreleased singles and the tracks of your albums.
- **Album.** A whole album, from your library or MusicBrainz, to add to, cut and reorder. **New edition** in a library album's panel starts here with that album's songs, cover and year, as a deluxe.
- **Songs.** Any released song on MusicBrainz, with its length. Add the artist's name to narrow the search.
- **Files.** Music files or a folder from your computer (dropping them on the sheet works too). Their tags become tracks, in album order; the files themselves stay where they are.

Until you name the artist, the album is by whoever its songs are by, and **Various Artists** once they are by several acts. **Songs by different artists** gives each track its own artist, for a compilation.

A created album sits in the Library with the others, with a mark on its cover saying what it is (Unreleased, Deluxe, Compilation…); the **Created** filter lists only these. It has its own stars, review, song scores and a place in your taste profile, the map and Wrapped. **Edit album** in its panel reopens the sheet. A few things work differently:

- **Nothing is looked up for it.** Eclipse never matches it to a release, so a deluxe you made stays apart from the original album. Its genres come from the library albums its songs came from, or else from its artist on MusicBrainz, and its cover is the one you gave it (an album you built on lends its own).
- **Shared songs count for both.** When a created album shares a song with another album in your library, a play of that song counts for both albums, in their panels, on Home and in Wrapped; totals count it once. A score you give the song on one shows on the other until you score it there yourself. A song only one of them lists counts for that one alone.
- **Plays.** A track that names your album's title is logged like any other. A track that names no album (a video, a file without tags) is logged under your album when its song and artist are on it.
- **It's out now.** An album marked unreleased has **It's out now** in its panel. Eclipse looks for the release on MusicBrainz: **Use this release** turns the entry into the official album, keeping your rating, review and song scores and taking the release's track list, year and genres in place of yours. **Just unmark it** only drops the mark and keeps the album as you made it.

Created albums are part of your shared profile file, track lists included, and come back as created albums when a profile is imported into your own library.

## Music files

**Add files** in the Library (or dropping music files or a folder anywhere on the window) brings in music you have on your computer: MP3, FLAC, M4A, Ogg, Opus, WAV, AIFF and WMA. Eclipse reads each file's tags for the song, artist, album, track number, year and cover. A file without tags is read by its name (`03 - Artist - Song.mp3`); WMA files always are.

Files that share an album become one album; every other file is a song. Each is then looked up on MusicBrainz, and a sheet shows what it would be added as before anything goes in:

- **Music that's out** is added as its real release, with its cover, year, genres and track list. A song offers its single and the album it's on; the album comes first when the file itself names it.
- **A song that isn't out** becomes an [unreleased single](#unreleased-singles). Eclipse remembers the names in the file's tags, so its plays are counted when you play the file.
- **An album that isn't out** goes in as your files name it, with the files as its track list, the cover from the files and its artist's genres.

Untick anything you don't want, pick another choice where there are several, and use the pencil to fix names Eclipse read wrong; it looks the item up again under the new names. If MusicBrainz doesn't answer, the item is left unticked with a **Try again** button, since Eclipse can't tell whether it's out.

Eclipse takes the names and the cover, and remembers where each file is so the song can [play in Eclipse](#playing-music). The files stay where they are and are never copied. If you move or rename one, Eclipse says it can't play that song; choose the file again under **Plays from** in the album's panel, where **Forget files** also drops the link. It reads up to 1,000 files at a time.

## Lists

A list is a canvas. **New list** under **Lists** opens one to arrange: **Music** adds albums and single songs, from your library first and then anything MusicBrainz lists, and **Words**, **Draw**, **Line** and **Ring** add the rest. An album's panel can put it on a list too.

- **Arranging.** Drag to move, a corner to resize, the handle above to tilt. Shift-click selects several, and Shift-drag on empty space draws a box round some. What's selected can turn from a sleeve into a record, show its name, go in front or behind, or be duplicated. The grid button lines records up in rows. Arrow keys nudge; Ctrl+Z, Ctrl+Y, Ctrl+D, Ctrl+A and Delete do what they usually do. Everything is kept as you go.
- **Look.** Stars, orbits, dots or nothing behind it, and a tint taken from the covers on it. That tint is the only color in Eclipse that isn't a cover itself.
- **Stats.** The average and spread of your ratings (songs count by the score you gave them), the highest rated, how many artists, years, running time, how often you've played it, and how close its genres are to your library's. Click a genre, a decade or a record to light it up on the canvas. A friend's list shows their ratings beside yours.
- **Card.** Makes a picture of one of your lists to copy or save, whether it's shared or not (see [Share cards](#share-cards)).
- **Sharing.** A list is **Private** until you switch it to **Shared**; then your friends can open it and save a copy. It needs an account (see [Friends](#friends)).

A list keeps the name, year, cover and genres of everything on it, so an album stays on it when it leaves your library. A list holds up to 300 things.

## Track lists

Each album's panel lists its tracks: number, title and length. The list is the album's original edition on MusicBrainz, which means the earliest official release, without the bonus tracks of later ones. Lists are fetched in the background after genres, one album every second or two, and the title bar shows how many are left. Opening an album moves it to the front. An album MusicBrainz can't match has no track list.

With [listening history](#listening-history), each track shows how many times you've played it, and the heading says how many of the album's tracks you've heard. Plays of tracks that aren't on the original edition (a deluxe bonus track, say) are listed under **Also played**.

## Listening history

Wrapped's listening slides and the play counts beside tracks come from these sources. All of them stay on your computer, and all but the play log are optional.

- **The play log.** While Eclipse is open it notes what plays in Windows media controls: the track, artist, album, app and how long you listened. A play counts once you've listened for 30 seconds, and only when the app reports an album name (many browser tabs don't), except for [unreleased singles](#unreleased-singles) in your library. The log is on unless you turn it off under **Settings → Covers and listening history**, where you can also clear it. Turning it off keeps what's already logged.
- **Spotify sync.** Picks up what you play on Spotify on any device, your phone included. While Eclipse is open it asks Spotify for your recently played tracks when it starts and every 15 minutes (or click **Sync now**). It's off until you connect, under **Settings → Covers and listening history → Spotify sync**. Spotify needs an app of your own to sign in to, which is free:
  1. In the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), click **Create app**. Add `http://127.0.0.1:43827/callback` as a Redirect URI and tick **Web API**.
  2. Copy the app's **Client ID** into Eclipse and click **Save** (or put it in `spotify.clientId` in `config.local.json`).
  3. Click **Connect Spotify…** and approve in your browser.

  On the website, the same sign-in also lets Eclipse show what your Spotify account is playing right now (it asks Spotify for one more permission, to read what's currently playing; a connection made before that shows **Connect again…**). The Windows app doesn't ask for it: it sees what's playing through Windows.

  Your app is in Spotify's development mode, which is fine for your own account. Anyone else using it must be added under the app's **User Management**. Spotify only shares your last 50 plays and not how long you listened, so a play counts as the whole track. If more than 50 plays happen while Eclipse is closed, the oldest are missed, and the card says when. The extended streaming history fills them in. The sign-in is kept encrypted with Windows' data protection, and **Disconnect** forgets it. Synced plays are kept unless you choose **Disconnect and remove plays**.
- **Spotify's extended streaming history.** On spotify.com, go to Account → Privacy → Download your data and request *Extended streaming history*. Spotify emails it within a few days. Under **Settings → Covers and listening history**, choose all the `Streaming_History_Audio_*.json` files at once. Every play comes in with its date, back to when your account began. Importing the same files again adds nothing twice. The shorter "Account data" export has no album names, so it can't be used.
- **Apple Music's play activity.** On privacy.apple.com, sign in, choose *Request a copy of your data* and select *Apple Media Services information*. Apple emails a download link, usually within a week. Unzip it and open the *Apple Music Activity* folder. Under **Settings → Covers and listening history → Apple Music play activity**, choose `Apple Music Play Activity.csv` and `Apple Music Library Tracks.json` together: the library fills in artists that some activity files leave out. Plays of 30 seconds or more come in with their date and time. If the export has no Play Activity file, `Apple Music - Play History Daily Tracks.csv` works too, with plays placed by day and album names taken from your library. Apple doesn't document these files, so Eclipse matches their columns loosely; if one can't be read, the message lists the columns it found.

Inside the dates an import covers, that service's plays are taken from the import and the log's entries from its app (Spotify, or Apple Music) are left out, so nothing is counted twice. Spotify's extended history also replaces synced plays in its dates, and synced plays replace the log's Spotify entries in the times the sync covers. Plays the log heard from other apps are always kept.

**November reminder.** Through November, a note at the top of the Library reminds you to request your Spotify and Apple Music history, since both take days to arrive and Wrapped comes out on December 1. It names only the services you seem to use (both, when there's no sign of either) and leaves out one whose import already reaches November. **Not this year** hides it until next November; **Remind me in November** under Listening history turns it off.

## Wrapped

Your Wrapped for a year comes out on December 1 and covers January 1 to November 30, in your local time. Through December and January a banner at the top of the Library opens it; the × on the banner hides it. After that, and for every past year, it's on the **Wrapped** card at the top of the Taste profile. In the story, click or press → to go on and ← to go back; **Esc** closes it.

Every slide is made from your own data, and a slide is left out when there isn't enough behind it:

- **Ratings** need 3 albums rated in the window. A rating counts for the date you gave it. If you re-rate an album, the year uses the rating it had on November 30.
- **Reviews** count for the date you first wrote them. Reviews written before Eclipse recorded that date count for the year you rated the album.
- **Listening** needs 30 plays and an hour of listening in the window. Without it you get the ratings and reviews slides only.
- **Top albums** are ranked by plays, but an album only qualifies if you heard at least 70% of the tracks on its original edition, so one song on repeat can't make an album your album of the year. For albums that aren't in your library, Eclipse looks the track list up on MusicBrainz (up to 40 albums per build). When no track list can be found, the album qualifies with 3 different tracks played. Singles you played that aren't in your library don't count as albums.
- **New artists** only appears when your history starts at least 180 days before the year does, since otherwise everyone would look new.

While a year is in season its numbers follow your library: import your Spotify history in December and the listening slides appear. On February 1 the year is fixed and kept as it was.

**Share slide** in the story makes a 1080×1920 image of the slide you're on, to copy or save.

### Music

Each slide plays a 30-second preview of the music it's about, named at the top left. A slide about an album or a song plays that music: the track of it you played most, or its opening track when you have no plays of it. Slides about the year as a whole take your favorites in turn: your most played songs, then tracks from your highest-rated albums. No song plays twice in one story.

- The previews come from Apple Music, or from Deezer when Apple Music doesn't have the song. This needs an internet connection; nothing is stored on disk. Eclipse sends those services the artist and title it's looking for, nothing else.
- A preview only plays when it is that song by that artist. When neither service has it, the slide plays another track from the same album, and failing that it stays quiet. The Top songs slide plays your top song or nothing.
- Opening the story pauses whatever you have playing, and closing it starts that again. Eclipse only restarts a player it paused itself.
- The speaker button (or **M**) turns the music off and on, and Eclipse remembers your choice. With the music off, your own player is left alone and no previews are fetched.

Once you've opened a year's Wrapped, it tags the albums it singled out: your five most played, the most played album of each month, your five-star albums, and standouts such as your longest review or the oldest record you rated. A tag shows on the album's cover in the Library and in its panel. Tags stay hidden until you've opened that year's Wrapped, so they never spoil it.

## Album covers

Covers come from the [Cover Art Archive](https://coverartarchive.org) by default. Under **Settings → Covers and listening history → Album covers** you can switch to Apple Music or Deezer. Both are often sharper and cover more albums. When the chosen source has no cover for an album, Eclipse tries the other two. Switching sources updates every cover you haven't picked yourself, in the background; the title bar shows how many are left. Apple Music allows about 20 searches a minute, so a large library takes a while.

To change one album's cover, open it and click **Change cover** on the artwork (**Add cover** when it has none). The picker offers:

- **Cover Art Archive:** every edition of the album with artwork (vinyl, regional and deluxe releases), when the album is matched on MusicBrainz.
- **Apple Music** and **Deezer:** search results for the album. Edit the search if the name differs there.
- **Your own:** choose an image file, paste one with Ctrl+V, drop one onto the picker, or use an image link (https only). You can also drop an image straight onto the cover in the album panel.

Images you add from your computer are scaled to at most 1200 px and saved in `%APPDATA%\eclipse\covers`. They show in Eclipse, on share cards and in your Discord status (see below). Exported profiles can't use them, so those show no cover for that album. Covers you picked never change automatically. **Use original cover** in the picker goes back to the automatic one.

## How the taste map is built

1. Every album gets one home genre: the tag that says the most about it. A heavy tag counts for more, and one that's on nearly everything counts for less. Up to 12 genres have their own gravity; an album whose genres are all smaller than that joins the one it is most like. Albums like none of them, or with no genres yet, sit apart under **Adrift**.
2. A genre's pull comes from how much you love it, not how many albums it has: each album adds its rating squared, so a pile of 2-star albums weighs little. More pull means a bigger body, a deeper well and more dust falling in. A brighter corona means a higher average rating.
3. Albums circle their genre by rating, 5 stars closest in, and lean toward the other genres they're tagged with. Genres that share many albums pull each other closer.
4. The layout is worked out from your library alone, so it comes out the same each time you open Eclipse until something in it changes. Rating an album moves it to its new orbit, and only its own genre is laid out again.
5. Friends and imported profiles stand behind your map and to its sides, at a distance that comes from genre match. Within someone's system each side is one of their top genres.

The curved space is drawn by the graphics card (WebGL) as lit contour lines. Without WebGL the map shows plain orbits instead. From far away records are points of light, brighter the higher you rated them; covers load as you get close. On a slow computer the map thins its dust, then softens the background, to keep up.

**Genre match** in comparisons is the cosine similarity of two people's rating-weighted genre profiles, blending specific genres (60%) and families (40%).

## Rewind

**Rewind**, on the map and the taste profile, brings up a time line. Drag it back and records leave, wells get shallower and re-rated albums return to the orbits they had; **Play** runs through all of it in about 12 seconds. Genres stay where they are today, so only their depth changes. **When they came out** goes by release year instead, leaving out albums without one.

It is for looking: nothing can be rated or played until you leave it, with **Back to today** or **Esc**.

## Routes

**Route**, on the map, finds a way from one album to another. Choose where it starts and ends, or let Eclipse choose with **Pick two for me**. It is up to 7 albums long, each close in genre to the last, using ones you rated 3½ stars or more and no artist twice between the ends. The × on a stop finds another way without it. A long jump, where nothing you own connects two stops, is drawn as a dashed line.

**Put in Up next** lines the albums up without starting them. Those that open in Spotify or another service may need a press of play there, as Up next does (see [Playing music](#playing-music)).

## Flying

**Fly**, on the taste map, puts you in a rocket. The galaxy is your map in 3D: genres are where they are on the map, at different heights, and their albums circle them, closer the higher you rated them. Albums you rated 4½ stars or more have a ring. Friends who share with you are out there too, with their own albums around them.

You start in the cockpit; **Outside** shows the ship from behind. Steer by dragging or with the arrow keys, or let the ship fly itself: click anything in sight, or open the **star chart** and choose an album, genre or friend.

Every album is a planet to land on. Its cover is the landing pad, and its songs are stones along a path, in order, with your scores and plays on them. Walk up to one to play the album from there or score the song. By the ship you can rate the album, read your review or open the album.

On a phone, drag to steer, and use the slider and **Boost** for speed. On the ground the left side of the screen walks and the right side looks around; tapping a song walks you to it. With reduced motion on in your system settings, the ship takes you places without the sway or the rush.


## Importing

Every import shows a preview first. Then choose:

- **Add to my library.** The albums become yours. Ratings you've already given are never overwritten.
- **Keep as a profile to compare.** For someone else's taste. It stays separate, and appears around your map like a friend.

| Source | What to export | What Eclipse reads |
| --- | --- | --- |
| RateYourMusic | Profile → *Export your data* (CSV) | Ratings (same half-star scale) and reviews |
| Album of the Year | albumoftheyear.org → Settings → export your ratings (CSV) | Ratings, converted from 0–100 to half stars (85 → 4½★; 0 counts as ½★, a blank as unrated), review text and the date you rated |
| Spreadsheet (CSV) | Any CSV with **artist** and **album** columns | Optional rating/score (5-star, 10- or 100-point, detected automatically), year, plays, review. A CSV with one row per play and a **track** column becomes play counts per album. |
| Spotify library | Account → Privacy → *Download your data* → `YourLibrary.json` | Saved albums, plus albums with 3+ saved songs |
| Spotify history | *Extended streaming history* → `Streaming_History_Audio_*.json` | Plays per album (streams over 30 s; albums with 5+ plays) |
| Apple Music library | privacy.apple.com → *Apple Media Services information* → `Apple Music Library Tracks.json` | Albums with 3+ songs in your library, or that you loved (or loved 2 songs of), with your play counts. Disliked albums are skipped. Loves don't become star ratings. |
| Apple Music history | The same export → `Apple Music Play Activity.csv` | Plays per album (over 30 s; albums with 5+ plays). Needs an artist column; otherwise import it under Listening history with the library file. |
| Eclipse profile | A friend's *Export profile…* file | Ratings and genres, so no lookups needed |
| Last.fm | A username | Top 300 albums by play count |

### Album of the Year

AOTY added a ratings export (CSV) to its settings page in April 2026. Use the **Album of the Year** card so the file is read on AOTY's 0–100 scale. Eclipse finds the artist, album, rating, release-year, review and rated-date columns by name. It skips site-average columns such as "Critic Score" or "User Score", and it handles a single "Artist - Album" column. If a file can't be read, the error lists the columns it found.

### Last.fm

Last.fm only allows account data to be read with an API key owned by a **Last.fm Pro** member. A free key gets "Pro Required". With a Pro member's key:

1. Create an API account at <https://www.last.fm/api/account/create>.
2. Copy `config.example.json` to `config.local.json` and put the key in `lastfm.apiKey`. Optionally set `lastfm.username` to pre-fill the import box.

Keys are only read by the app's main process and are never sent to the window's page. Without Pro, export your scrobbles to CSV with any scrobble-export tool and import that file under **Spreadsheet**.

## Share cards

Every **Share** button opens a share sheet with a live preview. Pick a format (Story 1080×1920, Square 1080×1080, Wide 1200×630) and a theme (dark or light), then **Copy image** or **Save PNG…**. The format, theme and the name you put on cards are remembered.

| Card | Where to find Share | What's on it |
| --- | --- | --- |
| Album | Album panel (rated albums) | Cover, title, artist, your stars and rating word. Your review only if you tick **Include your review**. |
| Taste profile | Taste profile header, Settings | Your four favorite covers, rating personality, albums rated, average, home family and top genres. |
| Taste match | “You and …” view of the Taste profile, Settings | Genre match as an eclipse (the closer your tastes, the more the two discs overlap), albums in common, rating agreement and albums you both love. |
| Taste map | **View** on the taste map, Settings | Your whole map, plus the genres that pull you hardest. Includes the friend you've brought closer, if any; `/eclipse map` in Discord always leaves them out. |
| List | **Card** on one of your lists | The list as you arranged it, with its name, how much is on it, your average, how many artists and its top genres. Untick **Include its stats** to give the picture the room, or tick **Include what it's about** to add what you wrote. |
| Wrapped slide | **Share slide** in the Wrapped story | The slide you're on, exactly as it looks in the story. Story size only, in Wrapped's own colors. |

Cards use the app's palette: black, white and grays, with color only in the artwork and a list's own tint (Wrapped slides keep Wrapped's colors). Covers are fetched at up to 1200 px (1000 px from Deezer). Nothing is uploaded; cards exist only where you paste or save them.

## Discord status

Eclipse can set your Discord status (Rich Presence) through the Discord desktop app running on the same computer. It's off until you turn it on under **Settings → Sharing and Discord**.

- **While music from your library plays:** *Listening to Eclipse*, with the track, the artist, a progress bar and, if you've rated the album, your stars. Its cover is shown and others see an **Album on MusicBrainz** button. Music counts as yours when its album is in your library, or when the song is one of your unreleased singles.
- **Otherwise:** *Playing Eclipse*, with the view you have open (library, taste map, comparing tastes, taste profile or settings) and how many albums you've rated. That includes music playing that isn't in your library: it never shows on your profile. The names of friends you compare with are never shown.

**Show on** picks the account when more than one is signed in to Discord on the computer. Your status then shows only there: while that account isn't signed in, Eclipse waits rather than use another. Until you pick one, it's the first account Eclipse finds.

Switches let you hide what's playing or your ratings. Turning the status off clears it. Discord also clears it when Eclipse closes.

Discord shows a status through a Discord *application*, whose name and artwork appear in it. Eclipse comes with its own, so turning the status on is all you need to do.

To show a different name or artwork, use your own application:

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**. Discord shows its name in your status.
2. Copy the **Application ID** from General Information.
3. In Eclipse, paste it under **Settings → Sharing and Discord → Discord status → Discord application** and click **Save**. **Use Eclipse's** switches back.
4. Optional: under **Rich Presence → Art Assets**, upload a square image named `eclipse`. It's shown when there's no album cover.

An ID saved in the app comes first, then `discord.clientId` in `config.local.json`, then Eclipse's own. The built-in ID is in `src/main/discord.js` (`DEFAULT_CLIENT_ID`). It isn't a secret: Discord shows it to anyone who sees the status.

Discord can only show a cover from a public link. The first time a cover you added from your computer is in your status, Eclipse uploads a copy (at most 512 px) to [catbox.moe](https://catbox.moe), anonymously, and shows the Eclipse logo until it's done. The link is saved in `discord-covers.json`, so each cover is uploaded once. Anyone with the link can see the image; nothing else is sent. A failed upload is tried again after 10 minutes.

Apart from those uploads, Eclipse talks to Discord only through Discord's local pipe on your computer. If Discord isn't open, Eclipse keeps trying every 15 seconds. Spotify sets its own Discord status, so with Spotify you may see both.

## Eclipse in Discord

With an Eclipse account that you sign in to with Discord, you can add Eclipse to your own Discord account and share from Discord itself, in any server or chat, whether or not Eclipse is in that server. Open **Settings → Sharing and Discord** and click **Add to Discord**; Discord asks you to confirm, and adds nothing but the command.

Type `/eclipse` and choose:

| Command | What it shares |
| --- | --- |
| `/eclipse album` | Your rating of an album. Start typing and pick from your rated albums. `review` adds your review. |
| `/eclipse taste` | Your taste profile. |
| `/eclipse map` | Your taste map, with only your own albums on it. |
| `/eclipse match` | How your taste matches a friend's. Pick someone who is your friend on Eclipse and signs in to it with Discord. |
| `/eclipse playing` | The song you have on, with your rating of its album if it's in your library. |
| `/eclipse list` | One of your lists, whether friends see it or not. Start typing and pick from them. `stats` off leaves its stats out, and `about` adds what you wrote about it. |

Each takes `format` (Wide unless you say, Square or Story) and `theme` (dark unless you say).

**You see it first.** The answer comes as a preview only you can see, with a **Post** button. Nothing reaches the chat until you press it; the preview then goes away. A preview you leave alone is forgotten after 20 minutes.

**Who draws the card.** Share cards are pictures Eclipse draws in its own window, so a command is handed to an Eclipse of yours that is open: the Windows app (minimized is fine), the website, or the app on your phone while it's on screen. It draws the same card the Share buttons make and sends it to your preview, usually within a few seconds. With no Eclipse open, or one that doesn't answer in time, the site answers instead with a shorter version in words (the cover, the title, your stars, your top genres) from what your account has synced. The taste map exists only as a picture, so in words it becomes your taste profile. **Draw the cards on this device** switches a device out of it.

**What it knows.** A command is yours when it comes from the Discord account you sign in to Eclipse with (a Google-only account adds Discord as a second sign-in on the website first). It reads only your own account, plus, for a match, the albums and ratings a friend already shares with you; a match with someone who isn't your friend on Eclipse is refused. What's playing is what your open devices have told your account. A card is kept on the site only between your preview and your post. Your reviews stay out unless you ask for one with `review`.

**How it reaches your devices.** Once you've added Eclipse to Discord, each open Eclipse keeps one question open with the site ("has Discord asked for anything?"), which the site answers the moment something has, or after about 20 seconds, and it is asked again. Before that, a device looks in once every five minutes.

### Setting it up on your own site

The command uses the same Discord application as signing in (and the Discord status, if you use the same one). Whoever runs the site does this once:

1. In the [Discord Developer Portal](https://discord.com/developers/applications), open the application. Copy its **Public Key** from General Information into `wrangler.jsonc` as `DISCORD_PUBLIC_KEY` (it isn't a secret), and under **Installation** tick **User Install**.
2. Make the new tables and deploy: `npx wrangler d1 migrations apply eclipse --remote`, `npm run build:web`, `npx wrangler deploy`.
3. Sign in to Eclipse as the owner and open **Settings → Sharing and Discord**. Click **Register the command**: the site tells Discord about `/eclipse`, as the application itself, with the Client ID and secret it already has. Only that one command is touched. When an update of Eclipse changes the command, this card says so and you click **Register again** once the site is deployed; until then the command works as it did before.
4. Copy the address shown there (`https://<site>/api/discord/interactions`) into the application's **Interactions Endpoint URL** under General Information and save. Discord checks the address as you save it; the card then says it's connected.

Every request Discord sends is signed, and the site takes only those signed with the application's key (`cloud/discord.mjs`).

## Keyboard shortcuts

Global media shortcuts work from any app:

| Action     | Default shortcut             |
| ---------- | ---------------------------- |
| Play/pause | `Ctrl + Alt + Shift + Space` |
| Next       | `Ctrl + Alt + Shift + →`     |
| Previous   | `Ctrl + Alt + Shift + ←`     |

Change them under `shortcuts` in `config.local.json` using [Electron accelerator syntax](https://www.electronjs.org/docs/latest/api/accelerator), then restart. A shortcut another app already holds is reported in the terminal.

In the app, **Esc** closes the album panel and the lyrics. While you time lyrics, **Space** marks a line and **Backspace** takes the last one back. In Wrapped, → (or Space) goes to the next slide, ← goes back, R starts over, M turns the music off or on and **Esc** closes it. On the map, scroll or double-click to zoom, drag to move, right-drag (or Shift-drag) to turn and tilt it, and click a genre or a person to fly in or a record to open it. From the keyboard, Tab steps through the genres and the people around them; with the map focused, the arrow keys move it, + and − zoom, and **Esc** steps back: from a person to everyone, then to your whole map. While flying, the arrow keys steer, W and S set the speed, Shift or Space boosts, F lands and takes off, V changes the view, M opens the star chart and **Esc** leaves. On an album, W A S D walks, Shift runs, Space jumps, Enter plays the song you're at, 1 to 9 and 0 (for 10) score it and P pauses.

## How media control works

Eclipse uses [`win-media-control-enhanced`](https://www.npmjs.com/package/win-media-control-enhanced) (MIT) to read the current Windows media session and send play/pause, next and previous to it, through PowerShell scripts, so there's nothing native to compile. Artwork is read by `src/main/smtc-artwork.ps1`, one long-running PowerShell process that compiles a few lines of C# against Windows metadata already on the system. These processes run with `-ExecutionPolicy Bypass` for that process only. No system setting is changed.

Music Eclipse plays itself (files and the embedded player) is played by the window and takes the place of the Windows session wherever what's playing is shown or logged; Windows lists it as a session of Eclipse's own, which Eclipse leaves out. Files reach the window as `eclipse-audio://track/<album>/<track>`, and only files the library remembers are served.

**Rate this album** matches the playing track's artist and album name on MusicBrainz. Some apps (many browser tabs) don't report an album name. For those, search for the album in the Library instead, or use **Rate this song** if it's a song that never came out (see [Unreleased singles](#unreleased-singles)).

## Project layout

```
shell/                 inside the exe; changing it needs a new installer
  boot.js              entry point: picks the newest code that fits this exe, runs it
  updater.js           checks update.json, downloads code bundles and installers
  common.js            versions, code bundle format, manifest signatures
  update-public-key.pem  verifies updates (the private key is never in the project)
scripts/
  release.js           builds and publishes releases (npm run release, build:win)
  keygen.js            makes the signing key pair (npm run keygen)
  blood.js             builds Eclipse's rules (npm run blood)
blood/                 Eclipse's rules, written in Blood: matching, imports, plays, Wrapped, tags, links, sync, the site's checks
  journeys.blood       the map at an earlier date (Rewind), and a way between two albums (Routes)
  lists.blood          what a list may hold, what of it a friend is sent, and its stats
  lyrics.blood         what lyrics say is sung when, and which answer is the song
  checks/              compares the rules with the JavaScript they replaced, and checks the lyrics rules and what a playing track is taken for
flight/                flying, written in Blood: a second, smaller module that runs in the window, for every frame
  galaxy.blood         the map in 3D: where each genre and album is
  ship.blood           the ship: steering, flying itself, landing, walking, taking off
  ground.blood         an album's ground, and where its songs stand
  shapes.blood         the shapes of the ship, the ground, the stones and the stars
  seeing.blood         what's in sight, which names have room, what's pointed at, the star chart
  window.blood         what the window asks for
  vec.blood            directions, chance and noise
  checks.js            checks all of it
src/                   the app code; ships as code updates
  core/                Eclipse itself, shared by the Windows app and the web app: no Node or Electron here
    eclipse.wasm       Eclipse's rules, built from blood/ (npm run blood)
    flight.wasm        flying, built from flight/ (npm run blood)
    blood.js           starts the rules and carries questions to them and answers back
    host.js            what the code asks of where it runs (saved data, the user's files, dialogs, sign-ins); each app fills it in
    app.js             everything the window asks for, by channel; background genre tagging, covers, track lists; what's playing
    store.js           the library: albums, ratings, lists, profiles
    lyrics.js          finds a song's lyrics, and keeps your own
    lists.js           gathers what a list's stats are counted from
    musicbrainz.js     album search, lookup, genres and track lists (rate-limited queue)
    plays.js           listening history: the play log and imported Spotify and Apple Music history
    listening.js       matches plays to albums and tracks
    links.js           adds from a pasted link: Apple Music, Spotify, Deezer, Bandcamp, MusicBrainz, SoundCloud, YouTube
    tags.js            reads a music file's tags: MP3, FLAC, Ogg, Opus, M4A, WAV, AIFF
    files.js           music files as things to add: grouped into albums and songs, looked up on MusicBrainz
    wrapped.js         a year's Wrapped: the numbers, when it's out, the tags it leaves
    covers.js          cover providers, automatic covers and covers you add
    previews.js        song previews for Wrapped, from Apple Music and Deezer
    importers.js       RateYourMusic, Album of the Year, CSV, Spotify, Apple Music and Eclipse profile parsers
    lastfm.js          Last.fm top-albums import
    spotify.js         opens searches in the Spotify app or web player
    playback.js        playing music: the embedded players' addresses, finding a record in your service
    spotifysync.js     Spotify sync: sign-in (PKCE) and recently played tracks
    share.js           share cards: artwork fetching and saving PNGs
    prefs.js           app preferences (prefs.json next to the library)
    sync.js            keeps this device and your account the same: what changed here, what changed elsewhere, newest wins
    account.js         signing in and out, what to do with a library that's already here, invites
    friends.js         friends: who they are, their albums as profiles, what they and your other devices are playing; says what this device plays
    discordshare.js    Eclipse in Discord on this device: waits for a /eclipse command, hands it to the window, sends the card back
    elsewhere.js       the web app's stand-in for Windows' media controls: what the Spotify account and your other devices are playing, to show only
    emitter.js         a small event emitter
  main/                the Windows app: the window, and what only a desktop app can do
    main.js            the window, carrying its calls to core/app.js, Discord status, shortcuts, updates, Wrapped slides as images
    host.js            the Windows side of core/host.js: files on disk, Electron's dialogs, Windows-protected sign-ins
    signin.js          the one-time listener on 127.0.0.1 a browser sign-in comes back to
    account.js         the Windows app's sign-in to Eclipse's site, through the browser, kept encrypted
    audio.js           serves the music files the library remembers to the window's audio player
    embeds.js          drives the embedded SoundCloud and YouTube players' frames
    media.js           Windows media session state and controls
    smtc-artwork.ps1   artwork reader (PowerShell + inline C#)
    discord.js         Discord status over Discord's local IPC pipe
    publiccovers.js    uploads local covers to catbox.moe so the Discord status can show them
    config.js          reads config.local.json
    capture.js         the development check (see below)
  preload.js           safe bridge between the window and the main process
  site.json            the address of Eclipse's site, for the Windows app's accounts (empty: none)
  renderer/
    index.html, styles.css
    phone.css          the same page on a phone: tabs along the bottom, sheets that fill the screen (the web app; the Windows window is never that narrow)
    app.js             helpers, star rating, album panel, navigation
    genres.js          genre families and taste-similarity math
    share.js           share cards (canvas renderer) and the share sheet
    covers.js          the cover picker
    unreleased.js      the sheet that adds an unreleased single, from what's playing or a link
    create.js          the sheet that creates and edits an album of your own, and where its songs come from
    files.js           the sheet that adds music files, and dropping them on the window
    engine.js          Eclipse's own playback: files, the embedded player, records handed to another app, Up next
    drag.js            picking up a record and dropping it on the player or at a score, and the dock the strip rises into
    orbits.js          where everything on the map sits: which genre an album circles, how much each weighs, the people around you (numbers only)
    space.js           the space itself: the camera, the bent sheet and its dust (WebGL), the records' pictures
    map.js             the one space behind every section: moves records between them, draws them, and the taste map with its controls
    journeys.js        Rewind and Routes: their words, buttons and the time line
    home.js            Home: what's playing as a record with a song on every orbit (the player you drop records on), Up next, recently rated, what's left to rate
    library.js, taste.js, import.js   the Library, the taste profile and Settings
    lyrics.js          Lyrics: the words over everything, other versions, editing and timing them
    lyricstage.js      draws the record, its light and the words around it
    flight.js          starts flying (flight.wasm) and asks it about each frame
    cosmos.js          draws the galaxy, the ship and an album's ground (WebGL)
    voyage.js          Flying: keys, mouse and touch, the words on screen, the star chart
    voyage.css         how those look
    lists.js           Lists: the overview, the canvas and arranging it, its stats, and the lists in an album's panel
    player.js          the strip at the bottom that shows what's playing on every screen but Home
    account.js         Your account in Settings, and the questions asked when signing in and out
    friends.js         friends: their card in Settings, a friend link's question, their ratings in the album panel, the row on Home, a friend's albums, how well you match
    discordshare.js    Eclipse in Discord: draws the card a /eclipse command asks for, and its card in Settings
    wrapped.js         Wrapped in the app: the banner, the story window, tags
    wrapped-story.js   the story engine (slides, counts, moon phases), in a shadow root
    wrapped-scenes.js  what each slide says and shows, from a year's numbers
    wrapped-haze.js    the WebGL haze behind the slides and the banner
    wrapped.css, wrapped-base.css   the story's styles; its font and CSS properties
    wrapped-card.*     the hidden page a slide is photographed on for a share card
    fonts/             Eclipse Display (the app's own headline face, drawn by scripts/build-font.js; `npm run font` rebuilds it),
                       Jost for text and Fraunces for Wrapped (both SIL Open Font License)
web/                   the web app: the same window and the same core, in a browser (see "The web app")
  main.js              start-up: fills in the host, answers what only each app can, gives the window `eclipse`
  host.js              the browser's side of core/host.js: data in IndexedDB, chosen and dropped files, downloads
  bridge.js            carries the window's calls to core/app.js and back, copying what crosses, as the two processes do
  electron.js          stands in for Electron so the web app bundles the very same src/preload.js
  net.js               fetch for the core: straight to sites that answer pages, through the proxy to those that don't
  proxy.js             the proxy itself (standard fetch only, so it runs in the local server and in the deployed site)
  embeds.js            drives the embedded SoundCloud and YouTube players by messages to their frames
  signin.js            a sign-in window and the callback page it comes back to
  account.js           this browser's sign-in to the site it came from, and arriving by an invite link
  slides.js            a Wrapped slide as a picture: drawn in a hidden frame, copied into one SVG, then a PNG
  sha256.js, shim.js   what a browser lacks or does differently: an immediate SHA-256, Buffer, the core's fetch
  worker.js            the service worker: keeps the app's files and the covers it has shown on the device, to open offline
  offline.js           starts that, and loads the page again as a newer version when nothing would be interrupted
  icons.js             the app's icon at the sizes a home screen asks for, from assets/eclipse-icon.png
  build.js             builds out/web (npm run build:web)
  serve.js             serves it on this computer with the proxy beside it (npm run web)
  page/                the web app's own few files: its styles, its name and icons for a home screen (manifest.webmanifest),
                       the sign-in callback page, the slide frame's script
cloud/                 Eclipse's site: the web app, accounts and sync, as one Cloudflare Worker (see "Accounts and sync")
  worker.mjs           the site: the proxy, the account server, and the web app's files for everything else
  auth.mjs             signing in with Discord or Google, signed-in devices, invites
  data.mjs             what an account holds: every part of the library with when it last changed, and cover pictures
  friends.mjs          friends and friend links, the parts of a library a friend may see, and what each device is playing
  discord.mjs          the /eclipse command in Discord: what Discord sends, handing a card to an open device, the answer in words, Post
  http.mjs             small helpers: answers, cookies, random codes
  migrations/          the database's tables
  serve.js             runs all of it on this computer (npm run cloud)
  checks/              checks of the account server (friends included), of sync between devices, of what the web app shows playing elsewhere, and of the /eclipse command
wrangler.jsonc         what Cloudflare's tool needs to run and deploy the site
```

Design tokens (colors, spacing, radii, motion) are defined once at the top of `src/renderer/styles.css`. The palette is black, white and grays only, and the look is a night sky: albums are records and stars, what's playing is a record with its songs in orbit. Headlines are set in Eclipse Display, everything else in Jost. On the map, rating is shown by orbit and size, and albums you share with a compared profile by a ring, so nothing depends on color. Motion that answers a click stays under 700 ms, the time records take to fly between sections. Two things keep moving: Home while music plays (the record turns and a moon travels the playing song's orbit), and the taste map, slowly, with dust falling into genres that barely turn. **Motion**, under **View** on the map, stops that. All of it is turned off when Windows' "Animation effects" setting is off; **Motion** turns the map's own back on.

Wrapped is the one exception, on purpose: its banner, story and tags use a night palette (indigo, ember, magenta, violet, moonlight) and slow, continuous motion, set in Fraunces. It keeps to itself. The story's styles live in a shadow root so they can't leak into the app, and the tokens for the banner and tags are in their own block of `styles.css`. With "Animation effects" off, the haze holds still and slides appear without counting up.

## Development check

Two environment variables help check the UI without clicking through it:

- `ECLIPSE_DATA_DIR` points the app at a separate data folder, so tests never touch your real library. Downloaded code updates go there too.
- `ECLIPSE_CAPTURE` saves a screenshot of each view to a folder, then quits. It also opens a list (if there is one) and the cover picker, opens two share sheets, saves every share card in each format and theme (`card-<kind>-<format>-<theme>.png`), and searches for and rates one album.
- `ECLIPSE_CAPTURE_WRAPPED`, set together with `ECLIPSE_CAPTURE`, photographs Wrapped instead: the banner, every slide of the newest year, a few share cards, then the tagged Library, an album panel, the Taste profile and Settings. Set it to `brief` to skip all but the first slide. It prints the song each slide plays, at a volume too low to hear, and leaves your player alone.
- `ECLIPSE_CAPTURE_PLAYER`, set together with `ECLIPSE_CAPTURE`, drags records onto the dock and onto Home's orbit player, plays a file album through into Up next and the embedded players, and photographs each step and the album panel, printing what is playing as it goes. It plays with the sound off and prints the link it would open instead of opening your service. It expects a test data folder holding an unreleased album with files, unreleased singles with a YouTube link, a SoundCloud link and neither, and one released album. Set it to `sessions` to keep the sound on and print how Windows lists Eclipse's own audio.
- `ECLIPSE_CAPTURE_CREATED`, set together with `ECLIPSE_CAPTURE`, creates a compilation, photographs it in the Library, its panel and the creation sheet, edits it and looks for its release, printing what each step returned. Use it with a test data folder.

- `ECLIPSE_CAPTURE_ACCOUNT`, set together with `ECLIPSE_CAPTURE` and with `ECLIPSE_SITE` pointing at the site on this computer (`npm run cloud`), signs in with the test sign-in without opening a browser, answers the question about the library that's there, syncs, rates an album and signs out, photographing each step. Use it with a test data folder.

The account server and sync have checks of their own, run against the site on this computer: `node cloud/checks/server.js` (with a database nobody has signed in to yet: delete `.wrangler/state` first) and then `node cloud/checks/sync.js <owner> <data folder>`, with the owner's name the first one prints and a copy of a data folder that has a library in it. `node cloud/checks/elsewhere.js` checks what the web app makes of Spotify's and other devices' word on what's playing; it needs no site. `node cloud/checks/discord.js` checks the `/eclipse` command, playing Discord itself; run the site for it with `node cloud/serve.js --discord-check`, which gives it a database of its own.

```powershell
$env:ECLIPSE_DATA_DIR = "$env:TEMP\eclipse-test"; $env:ECLIPSE_CAPTURE = "$env:TEMP\eclipse-shots"; mkdir $env:ECLIPSE_CAPTURE -Force; npm start
```

### The rules

What Eclipse works out, as opposed to what it fetches, saves or draws, is written in [Blood](https://github.com/anomalyco/blood) in `blood/` and runs as WebAssembly in the Windows app, the web app and the site. The JavaScript in `src/core` and `cloud/` asks it (`blood.call('lib.key', artist, title)`), and does the network, the files and the database itself. Checking Discord's signatures and hashing stay with the platform's own cryptography.

After changing anything in `blood/`, run `npm run blood` and commit the new `src/core/eclipse.wasm` with it. That needs Blood 0.0.26 and LLVM 21, on `PATH` or in `BLOOD_HOME` and `LLVM_HOME`; nothing else does, releases included. `node scripts/blood.js --check` only checks the code.

`node blood/checks/compare.js <folder>` asks the rules and the JavaScript they replaced the same made-up questions and shows any answer that differs. `<folder>` holds that older source (for example `git worktree add ../eclipse-before 7ba157d`); add names such as `library sync` to compare only those parts.

`node blood/checks/lyrics.js` checks the lyrics rules on made-up words.

Flying is a second module, built from `flight/` into `src/core/flight.wasm` by the same `npm run blood`; commit it the same way. It runs in the window itself, because a frame can't wait for an answer from another process, so the page's rules allow WebAssembly. `node flight/checks.js` checks it: getting to every album without going through anything, landing, walking to every song, and how long a frame takes.

`node blood/checks/playing.js` checks which library album a playing track is taken for, however the player credits its artists.

## Troubleshooting

- **An album has no genres.** MusicBrainz couldn't match its title and artist. Add genres in the album panel, or check the spelling and click **Re-tag**.
- **"Tagging genres…" is paused.** If MusicBrainz is unreachable, Eclipse retries every minute.
- **"Nothing playing" while music plays.** The app must publish Windows media controls. If the media flyout (volume keys) doesn't show your music, Eclipse can't see it either.
- **Wrapped has no listening slides.** It needs 30 plays and an hour of listening between January and November. Import your Spotify extended streaming history or Apple Music play activity, or leave the play log on and they'll be there next year.
- **A Wrapped slide is silent.** Check the speaker button at the top right of the story, and that you're online. A slide stays quiet when neither Apple Music nor Deezer has a preview of its song. Apple Music allows about 20 searches a minute, so if you skip ahead quickly a song can take a few seconds to start.
- **An album you played all year isn't a top album.** It needs 70% of its original edition's tracks heard. Open the album to see which tracks count.
- **library.json was unreadable.** Eclipse moves the damaged file aside as `library.json.broken-<time>` and starts fresh rather than overwriting it.
