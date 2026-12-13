'use strict';

// Where Eclipse runs. Everything in src/core is the same code in the Windows
// app and in the browser; whatever differs between the two is asked of this
// one object. The Windows app fills it in from src/main/host.js before
// anything else runs (`Object.assign(host, ...)`); the web app fills it in
// with its own. Nothing in src/core may require node: modules or electron;
// the one Node thing it uses is Buffer, which the web build brings along.
//
// What a host provides:
//
//   platform        'desktop' or 'web'.
//   capture         true while the development check is running.
//
//   data            Eclipse's own saved data, by name ('library.json',
//                   'covers/<file>'). All of it answers at once.
//     read(name)              the text, or null when there is none. Throws when it can't be read.
//     write(name, text)       replaces it whole (never leaves half a file).
//     append(name, text)
//     remove(name)
//     readBytes(name)         a Buffer, or null.
//     writeBytes(name, buf)
//     has(name)
//     list(folder)            the names in a folder ([] when there is none).
//     keepAside(name)         moves an unreadable file out of the way; returns what it's called now.
//     where(name)             where it is, for showing ('' when that means nothing).
//
//   files           The user's own files, each known by a reference the host
//                   makes up (on Windows, its path). The page never sees one.
//     clean(ref)              the reference in the form the library keeps, or '' when it isn't one.
//     resolve(ref)            a chosen or dropped reference, made whole.
//     join(folder, name)      the reference of something in a folder.
//     name(ref)               its file name.
//     folder(ref)             the folder it's in.
//     kind(ref)               Promise: 'file', 'folder' or ''.
//     list(ref)               Promise: the names in a folder.
//     size(ref)               Promise: bytes.
//     text(ref)               Promise: its text.
//     open(ref)               Promise: { size, read(pos, len) -> Promise<Buffer>, close() }.
//
//   random(n)       n random bytes, as a Buffer.
//   sha256(data)    the SHA-256 of a Buffer or string, as a Buffer.
//   image.jpeg(buf, side, quality)
//                   a picture as a JPEG at most `side` wide or tall (a Buffer), or null. May be a Promise.
//
//   secrets         Sign-ins that must not sit in the open.
//     available()             whether they can be kept safely here.
//     read(name)              the secret, or ''.
//     write(name, value)
//     remove(name)
//
//   signIn          Coming back from a sign-in page in the browser.
//     redirectUri             where the service sends the browser back to.
//     waitForCode(url, state) opens `url`; Promise of the code it comes back with.
//     cancel()
//
//   account         Eclipse's site, where accounts live, and this device's sign-in to it.
//     site                    its address ('' when this Eclipse has none: no accounts then).
//     has()                   whether this device may be signed in (a browser can't tell: true).
//     fetch(path, init)       asks the site as this device. Promise of a Response.
//     begin(way)              signs in with 'discord' or 'google'. Promise, done when signed in;
//                             rejects with words to show. A browser leaves the page instead.
//     add(way)                adds a second sign-in to the account (a browser only).
//     end()                   forgets the sign-in on this device.
//     arrived                 how a sign-in that left the page came back ('' when it didn't).
//     invite                  the invite this visit came with ('' for none).
//
//   openExternal(url)         Promise; rejects when nothing opens it.
//   pick({ title, folder, multiple, filters })
//                   Promise: the references the user chose, or null.
//   save({ title, name, filters, data })
//                   lets the user keep a file. `data` is a string, a Buffer, or a
//                   function giving one. Promise: { ok: true, path } or { ok: false, canceled: true }.
//
//   config()        { config, error }: keys and settings the user keeps outside the app.
//   info()          { configFile, shortcuts }, for the settings screen.
//   audioUrl(albumId, trackIndex)
//                   the address the page plays one of the library's files from.
//
//                   On the web, also `friend` (the friend link it arrived by)
//                   and `forgetFriend()`.
//   media           What other players are playing, when the host can tell:
//                   { state, artwork, hasPolled, polledAt, command(action),
//                   setPlaying(appId, on), on('state' | 'artwork', fn) }.
//   send(channel, payload)    tells the page something.

module.exports = {};
