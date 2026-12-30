import test from 'node:test';
import assert from 'node:assert/strict';
import { FlvSplitter, FlvHub, FLV_HEADER, describeTag } from '../server/flv.js';
import { layout } from '../server/vcam.js';
import { validInput, validOutput, rtmpTarget, redact, friendly, JpegSplitter, Chunker, isLocalHost } from '../server/util.js';

const tag = (type, ts, body) => {
  const b = Buffer.alloc(11 + body.length + 4);
  b[0] = type; b.writeUIntBE(body.length, 1, 3); b.writeUIntBE(ts & 0xffffff, 4, 3); b[7] = ts >>> 24;
  Buffer.from(body).copy(b, 11); b.writeUInt32BE(11 + body.length, 11 + body.length);
  return b;
};
const stream = [tag(18, 0, [2]), tag(9, 0, [0x17, 0, 1]), tag(8, 0, [0xaf, 0, 1]), tag(9, 0, [0x17, 1, 9]), tag(8, 10, [0xaf, 1, 5]), tag(9, 33, [0x27, 1, 9]), tag(9, 2000, [0x17, 1, 9]), tag(9, 2033, [0x27, 1, 9])];

test('FLV terpecah benar walau datang byte demi byte', () => {
  const got = [], s = new FlvSplitter(t => got.push(t));
  for (const b of Buffer.concat([FLV_HEADER, ...stream])) s.push(Buffer.from([b]));
  assert.deepEqual(got.map(t => t.ts), [0, 0, 0, 0, 10, 33, 2000, 2033]);
  assert.deepEqual(got.map(t => t.key), [false, false, false, true, false, false, true, false]);
});

test('tujuan yang masuk belakangan mulai dari keyframe dengan timestamp 0', () => {
  const hub = new FlvHub(), out = [];
  stream.slice(0, 5).forEach(b => hub.tag(describeTag(b)));
  hub.subscribe(b => { out.push(b); });
  stream.slice(5).forEach(b => hub.tag(describeTag(b)));
  assert.deepEqual(out[0], FLV_HEADER);
  const t = out.slice(1).map(describeTag);
  assert.deepEqual(t.map(x => [x.type, x.config, x.key, x.ts]), [[18, false, false, 0], [9, true, false, 0], [8, true, false, 0], [9, false, true, 0], [9, false, false, 33]]);
});

test('antrean penuh melompat ke keyframe berikutnya dan waktu tetap maju', () => {
  const hub = new FlvHub(), out = []; let full = false;
  hub.subscribe(b => { if (full) { full = false; return false; } out.push(b); });
  stream.slice(0, 4).forEach(b => hub.tag(describeTag(b)));
  full = true;
  stream.slice(4).forEach(b => hub.tag(describeTag(b)));
  const ts = out.slice(1).map(b => describeTag(b).ts);
  assert.deepEqual(ts, [...ts].sort((a, b) => a - b));
  assert.equal(describeTag(out.at(-2)).key, true);
});

test('alamat berbahaya ditolak', () => {
  for (const u of ['file:///etc/passwd', 'concat:a|b', 'pipe:0', 'rtmp://a b', '-i', '']) { assert.equal(validInput(u), false, u); assert.equal(validOutput('rtmp', u), false, u); }
  assert.ok(validInput('rtsp://10.0.0.2/live') && validOutput('rtmp', 'rtmps://x.y/live') && validOutput('srt', 'srt://h:9000'));
  assert.equal(validOutput('srt', 'rtmp://x/y'), false);
  assert.ok(isLocalHost('localhost:8787') && !isLocalHost('localhost.evil.com') && !isLocalHost(undefined));
});

test('key digabung dan disensor', () => {
  assert.equal(rtmpTarget({ url: 'rtmp://h/live/', key: 'abc?x=1' }), 'rtmp://h/live/abc?x=1');
  assert.equal(redact('gagal rtmp://h/live/rahasia', ['rahasia']), 'gagal rtmp://h/live/•••');
});

test('pemecah JPEG dan blok', () => {
  const f = [], j = new JpegSplitter(b => f.push([...b]));
  j.push(Buffer.from([0xff, 0xd8, 1, 0xff])); j.push(Buffer.from([0xd9, 0xff, 0xd8, 2, 0xff, 0xd9]));
  assert.deepEqual(f, [[255, 216, 1, 255, 217], [255, 216, 2, 255, 217]]);
  const c = [], k = new Chunker(3, b => c.push([...b])); k.push(Buffer.from([1, 2])); k.push(Buffer.from([3, 4, 5, 6, 7]));
  assert.deepEqual(c, [[1, 2, 3], [4, 5, 6]]);
});

test('pesan gagal ramah dan tanpa stream key', () => {
  assert.match(friendly('[tcp @ 0x1] Connection to tcp://h failed: Connection refused', []), /menolak koneksi/);
  assert.equal(friendly('[flv @ 0x1] aneh rahasia', ['rahasia']), 'aneh •••');
});

test('susunan memori kamera virtual sama dengan milik OBS', () => {
  const l = layout(1280, 720, 30);
  assert.deepEqual(l.offsets, [96, 1382528, 2764960]); assert.equal(l.size, 4147392);
  assert.equal(l.head.readUInt32LE(28), 1280); assert.equal(l.head.readBigUInt64LE(40), 333333n);
});
