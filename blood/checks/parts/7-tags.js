'use strict';

const f = require('../fuzz');

// Music files of every kind Eclipse reads, made up, and some then damaged.
const be = (n, len = 4) => { const b = Buffer.alloc(len); b.writeUIntBE(n, 0, len); return b; };
const le = (n, len = 4) => { const b = Buffer.alloc(len); b.writeUIntLE(n, 0, len); return b; };
const safe = (n) => Buffer.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);
const junk = (n) => Buffer.from(f.many(n, () => f.int(256)));
const image = () => Buffer.concat([f.pick([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from([0x89, 0x50, 0x4e, 0x47]), junk(4)]), junk(f.int(400)), f.rnd() < 0.05 ? Buffer.alloc(f.int(300000), 7) : Buffer.alloc(0)]);
const word = () => f.pick([f.title, f.title, f.artist, f.mess, () => ''])();

function encoded(text, enc) {
  if (enc === 0) return Buffer.from(text, 'latin1');
  if (enc === 3) return Buffer.from(text, 'utf8');
  const le16 = Buffer.from(text, 'utf16le');
  if (enc === 2) return Buffer.from(le16).swap16();
  return f.rnd() < 0.5 ? Buffer.concat([Buffer.from([0xff, 0xfe]), le16]) : f.rnd() < 0.8 ? Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(le16).swap16()]) : le16;
}
const unsynced = (b) => { const out = []; for (const x of b) { out.push(x); if (x === 0xff) out.push(0); } return Buffer.from(out); };

function id3() {
  const ver = f.pick([2, 3, 3, 4, 4, 5]);
  const flags = f.pick([0, 0, 0, 0x80, 0x40, 0x10]);
  const frames = [];
  const ids = ver === 2 ? ['TT2', 'TP1', 'TP2', 'TAL', 'TRK', 'TPA', 'TYE', 'TLE', 'PIC', 'COM'] : ['TIT2', 'TPE1', 'TPE2', 'TALB', 'TRCK', 'TPOS', 'TDRC', 'TYER', 'TLEN', 'APIC', 'APIC', 'COMM', 'TXXX'];
  for (let n = f.int(12); n > 0; n--) {
    const id = f.pick(ids);
    const enc = f.pick([0, 1, 2, 3, 3, 7]);
    const text = /^T(RK|RCK|POS|PA)/.test(id) ? f.pick(['3', '03/12', '0', 'x', '7']) : /^T(DRC|YE)/.test(id) ? f.pick(['1997', '2016-02-14', '97', 'c. 1973']) : /^TLE/.test(id) ? f.pick(['215000', '0', 'x', '9'.repeat(9)]) : [word(), ...f.many(f.pick([0, 0, 1]), word)].join('\0');
    let data = /PIC$|APIC/.test(id)
      ? Buffer.concat([Buffer.from([enc]), id === 'PIC' ? Buffer.from('JPG') : Buffer.from(f.pick(['image/jpeg\0', '\0', 'image/png\0'])), Buffer.from([f.pick([3, 3, 0, 4])]), encoded('cover', enc === 7 ? 0 : enc), enc === 1 || enc === 2 ? Buffer.alloc(2) : Buffer.alloc(1), image()])
      : Buffer.concat([Buffer.from([enc]), encoded(text, enc === 7 ? 0 : enc)]);
    let ff = f.pick([0, 0, 0, 0, 1, 2, 4, 0x80]);
    if (ver === 4 && ff === 2) data = unsynced(data);
    if (ver === 4 && ff === 1) data = Buffer.concat([be(data.length), data]);
    if (ver === 2) ff = 0;
    frames.push(ver === 2 ? Buffer.concat([Buffer.from(id), be(data.length, 3), data]) : Buffer.concat([Buffer.from(id), ver === 4 && f.rnd() < 0.9 ? safe(data.length) : be(data.length), be(ff, 2), data]));
  }
  let body = Buffer.concat([flags & 0x40 ? (ver === 4 ? safe(6) : be(6)) : Buffer.alloc(0), flags & 0x40 ? Buffer.alloc(ver === 4 ? 2 : 6) : Buffer.alloc(0), ...frames, Buffer.alloc(f.int(30))]);
  if (flags & 0x80 && ver < 4) body = unsynced(body);
  return Buffer.concat([Buffer.from('ID3'), Buffer.from([ver, 0, flags]), safe(body.length), body, flags & 0x10 ? Buffer.alloc(10) : Buffer.alloc(0)]);
}

const pad = (t, n) => { const b = Buffer.alloc(n); b.write(t, 'latin1'); return b; };
const id3v1 = () => Buffer.concat([Buffer.from('TAG'), pad(word(), 30), pad(word(), 30), pad(word(), 30), pad(f.pick(['1997', '', '20']), 4), pad('comment', 28), Buffer.from([0, f.int(14), 1])]);

function mpeg() {
  const v1 = f.rnd() < 0.7;
  const head = Buffer.from([0xff, v1 ? 0xfb : f.pick([0xf3, 0xe3]), ((1 + f.int(14)) << 4) | (f.int(3) << 2) | (f.int(2) << 1), f.pick([0x00, 0xc0])]);
  const rate = { 1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], 2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] }[v1 ? 1 : 2][head[2] >> 4];
  const hz = [44100, 48000, 32000][(head[2] >> 2) & 3] / (v1 ? 1 : head[1] === 0xf3 ? 2 : 4);
  const len = Math.floor(((v1 ? 144 : 72) * rate * 1000) / hz) + ((head[2] >> 1) & 1);
  const frame = Buffer.alloc(Math.max(len, 60)); head.copy(frame);
  const side = 4 + (v1 ? (head[3] ? 17 : 32) : (head[3] ? 9 : 17));
  const kind = f.pick(['', 'Xing', 'Info', 'VBRI']);
  const first = Buffer.from(frame);
  if (kind === 'VBRI' && first.length > 60) { first.write('VBRI', 36); first.writeUInt32BE(f.int(90000), 50); } else if (kind && first.length > side + 12) { first.write(kind, side); first.writeUInt32BE(f.pick([0, 1, 3]), side + 4); first.writeUInt32BE(f.int(90000), side + 8); }
  return Buffer.concat([junk(f.pick([0, 0, 3, 40])), first.subarray(0, len), frame.subarray(0, len), frame.subarray(0, len)]);
}

const picture = () => { const img = image(); return Buffer.concat([be(f.pick([3, 0])), be(10), Buffer.from('image/jpeg'), be(2), Buffer.from('ab'), Buffer.alloc(16), be(img.length), img]); };
function comments() {
  const rows = f.many(f.int(10), () => { const k = f.pick(['TITLE', 'Title', 'ARTIST', 'ARTIST', 'albumartist', 'ALBUM ARTIST', 'ALBUM', 'TRACKNUMBER', 'DISCNUMBER', 'DATE', 'YEAR', 'COMMENT', 'METADATA_BLOCK_PICTURE', 'COVERART', '']); return Buffer.from(`${k}${f.maybe(0.95, '=')}${k === 'METADATA_BLOCK_PICTURE' ? picture().toString('base64') : k === 'COVERART' ? image().toString('base64') : /NUMBER/.test(k) ? f.int(20) : /DATE|YEAR/.test(k) ? f.pick(['1997', '2016-02-14']) : word()}`); });
  return Buffer.concat([le(6), Buffer.from('eclips'), le(rows.length), ...rows.flatMap((r) => [le(r.length), r])]);
}
function flac() {
  const info = Buffer.alloc(34); const hz = f.pick([44100, 48000, 96000, 0]); info[10] = hz >> 12; info[11] = (hz >> 4) & 255; info[12] = ((hz & 15) << 4) | 2; info.writeUInt32BE(f.int(2 ** 31), 14); info[13] = 0xf0 | f.pick([0, 0, 0, 1]);
  const blocks = [[0, info], ...f.many(f.int(4), () => f.pick([[4, comments()], [6, picture()], [1, Buffer.alloc(f.int(90))]]))];
  return Buffer.concat([Buffer.from('fLaC'), ...blocks.flatMap(([t, b], i) => [Buffer.from([t | (i === blocks.length - 1 ? 0x80 : 0)]), be(b.length, 3), b]), junk(50)]);
}
function ogg() {
  const opus = f.rnd() < 0.5;
  const ident = opus ? Buffer.concat([Buffer.from('OpusHead'), Buffer.from([1, 2]), le(312, 2), Buffer.alloc(7)]) : Buffer.concat([Buffer.from([1]), Buffer.from('vorbis'), le(0), Buffer.from([2]), le(f.pick([44100, 48000, 0])), Buffer.alloc(14)]);
  const said = Buffer.concat([opus ? Buffer.from('OpusTags') : Buffer.concat([Buffer.from([3]), Buffer.from('vorbis')]), comments()]);
  const laces = (p) => [...Array(Math.floor(p.length / 255)).fill(255), p.length % 255];
  const page = (table, data, at) => { const g = Buffer.alloc(8); g.writeBigInt64LE(BigInt(at)); return Buffer.concat([Buffer.from('OggS'), Buffer.from([0, 0]), g, Buffer.alloc(12), Buffer.from([table.length]), Buffer.from(table), data]); };
  const pages = []; const all = f.rnd() < 0.3 ? [[...laces(ident), ...laces(said)], Buffer.concat([ident, said])] : null;
  if (all) { const t = all[0]; let o = 0; for (let i = 0; i < t.length; i += 200) { const part = t.slice(i, i + 200); const n = part.reduce((a, b) => a + b, 0); pages.push(page(part, all[1].subarray(o, o + n), 0)); o += n; } } else { pages.push(page(laces(ident), ident, 0)); const t = laces(said); let o = 0; for (let i = 0; i < t.length; i += 100) { const part = t.slice(i, i + 100); const n = part.reduce((a, b) => a + b, 0); pages.push(page(part, said.subarray(o, o + n), 0)); o += n; } }
  const tail = junk(40); pages.push(page([40], tail, f.pick([0, -1, 100, 48000 * f.int(400)])));
  return Buffer.concat(pages);
}
const atom = (t, ...d) => { const b = Buffer.concat(d); return f.rnd() < 0.95 ? Buffer.concat([be(b.length + 8), Buffer.from(t, 'latin1'), b]) : Buffer.concat([be(1), Buffer.from(t, 'latin1'), Buffer.alloc(4), be(b.length + 16), b]); };
function mp4() {
  const item = () => { const t = f.pick(['©nam', '©ART', 'aART', '©alb', '©day', 'trkn', 'disk', 'covr', '©cmt']); return atom(t, atom('data', Buffer.alloc(8), t === 'trkn' || t === 'disk' ? Buffer.from([0, 0, 0, f.int(15), 0, 9]) : t === 'covr' ? image() : Buffer.from(t === '©day' ? '2016-02-14T00:00:00Z' : word()))); };
  const v1 = f.rnd() < 0.3;
  const mvhd = v1 ? Buffer.concat([be(0x01000000), Buffer.alloc(16), be(f.pick([1000, 0, 44100])), Buffer.alloc(4), be(f.int(2 ** 30)), Buffer.alloc(20)]) : Buffer.concat([Buffer.alloc(12), be(f.pick([1000, 600, 0])), be(f.pick([f.int(2 ** 28), 0xffffffff, 0])), Buffer.alloc(20)]);
  const ilst = atom('ilst', ...f.many(f.int(9), item));
  const meta = f.rnd() < 0.8 ? atom('meta', Buffer.alloc(4), atom('hdlr', Buffer.alloc(24)), ilst) : atom('meta', atom('hdlr', Buffer.alloc(24)), ilst);
  const moov = atom('moov', atom('mvhd', mvhd), atom('trak', junk(20)), atom('udta', meta));
  const parts = [atom('ftyp', Buffer.from('M4A isom')), f.rnd() < 0.5 ? atom('mdat', f.rnd() < 0.1 ? Buffer.alloc(200001) : junk(200)) : atom('free', Buffer.alloc(9)), moov];
  return Buffer.concat(f.rnd() < 0.5 ? parts : [...parts, atom('mdat', junk(100))]);
}
function chunks(big) {
  const num = big ? be : le;
  const chunk = (id, d) => Buffer.concat([Buffer.from(id), num(d.length), d, Buffer.alloc(d.length % 2)]);
  const info = () => Buffer.concat([Buffer.from(f.pick(['INFO', 'INFO', 'adtl'])), ...f.many(f.int(7), () => { const t = Buffer.from(`${f.pick(['', word()])}${f.maybe(0.8, '\0')}`); return Buffer.concat([Buffer.from(f.pick(['INAM', 'IART', 'IPRD', 'ICRD', 'ITRK', 'ISFT'])), le(t.length), t, Buffer.alloc(t.length % 2)]); })]);
  const list = [chunk('fmt ', Buffer.concat([Buffer.alloc(8), le(f.pick([176400, 0])), Buffer.alloc(4)])), ...f.many(f.int(4), () => f.pick([() => chunk('LIST', info()), () => chunk(f.pick(['id3 ', 'ID3 ']), id3()), () => chunk('junk', junk(f.int(30)))])()), chunk('data', f.rnd() < 0.1 ? Buffer.alloc(200001) : junk(f.int(3000)))];
  return Buffer.concat([Buffer.from(big ? 'FORM' : 'RIFF'), num(9), Buffer.from(big ? f.pick(['AIFF', 'AIFC']) : 'WAVE'), ...(f.rnd() < 0.5 ? list : list.reverse())]);
}
const KINDS = { mp3: () => Buffer.concat([f.maybe(0.8, id3, () => Buffer.alloc(0)), mpeg(), f.maybe(0.4, id3v1, () => Buffer.alloc(0))]), flac: () => Buffer.concat([f.maybe(0.1, id3, () => Buffer.alloc(0)), flac()]), ogg, mp4, wav: () => chunks(false), aiff: () => chunks(true), other: () => f.pick([() => junk(f.int(500)), () => Buffer.alloc(0), () => Buffer.concat([Buffer.from([0x30, 0x26, 0xb2, 0x75]), junk(60)])])() };
const damaged = (b) => { const d = Buffer.from(b); const x = f.rnd(); if (x < 0.35) return d.subarray(0, f.int(d.length + 1)); for (let n = 1 + f.int(6); n > 0 && d.length; n--) d[f.int(Math.min(d.length, x < 0.7 ? 200 : 1e9))] = f.pick([0, 255, 1, f.int(256)]); return d; };

module.exports = async ({ same, old, blood }) => {
  f.reseed(71);
  const host = old('src/core/host.js');
  let file = null;
  host.files = { open: async () => ({ size: file.length, read: async (pos, len) => file.subarray(pos, pos + Math.max(0, len)), close: async () => {} }) };
  const { readTags } = old('src/core/tags.js');
  const list = f.many(24000, (i) => { const kind = Object.keys(KINDS)[i % 7]; const b = KINDS[kind](); return { kind, data: i % 3 === 2 ? damaged(b) : b }; });
  const was = new Map(); const seen = {};
  const plain = (t) => ({ ...t, ...Object.fromEntries(['title', 'artist', 'albumArtist', 'album'].map((k) => [k, t[k].toWellFormed()])), art: t.art ? t.art.toString('base64') : '' });
  for (const x of list) { file = x.data; const t = plain(await readTags('x')); was.set(x, t); const s = seen[x.kind] || (seen[x.kind] = { files: 0, title: 0, ms: 0, art: 0 }); s.files++; for (const k of ['title', 'ms', 'art']) if (t[k]) s[k]++; }
  let asks = 0; let most = 0;
  const read = (x) => {
    const h = blood.call('tags.open', x.data.length);
    try {
      for (let i = 0; i < 5000; i++) {
        const r = blood.call('tags.read', h);
        if (r.len === undefined) { most = Math.max(most, i); return { ...r, art: r.art ? blood.call('tags.cover', h) : '' }; }
        asks++;
        blood.say('tags.give', Buffer.concat([Buffer.from(`${h}\u0001${r.from}\u0001${r.len}\u0001`), x.data.subarray(r.from, r.from + r.len)]));
      }
      throw new Error('kept asking');
    } finally { blood.call('tags.drop', h); }
  };
  same('tags', list, (x) => was.get(x), read);
  console.log(`  covers ${JSON.stringify(seen)}, ${(asks / list.length).toFixed(1)} reads a file, at most ${most}`);
};
Object.assign(module.exports, { KINDS, damaged });
