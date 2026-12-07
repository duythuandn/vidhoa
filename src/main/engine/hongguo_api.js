'use strict';
// Hongguo App-API (kênh app Android chính thức của Hongguo / com.phoenix.read):
// đăng ký một thiết bị khách ẩn danh, ký yêu cầu theo đúng giao thức của app,
// lấy mô hình phát (video_model) của từng tập -> URL file + spade_a ->
// suy ra khoá CENC ngay trên máy -> ffmpeg giải mã khi tải.
// Đây là đường tải DUY NHẤT lấy được hình thật của các bộ bật protectedPlayback:
// file trên CDN là MP4 mã hoá CENC (encv/sinf/schm=cenc — đã soi cấu trúc file
// 28/11/2026), không phải "xáo trộn"; thiếu khoá thì giải mã ra hình rác.
// Toàn bộ thuật toán ký (SM3, Gorgon, Helios, Argus 551, Ladon) và suy khoá
// spade_a đã đối chiếu khớp 100% với các vector kiểm chứng công khai.
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');

// ---------- byte helpers ----------
const u32 = (v) => v >>> 0;
function le32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(u32(v)); return b; }
function be32(v) { const b = Buffer.alloc(4); b.writeUInt32BE(u32(v)); return b; }
function md5raw(buf) { return crypto.createHash('md5').update(buf).digest(); }
function rol32(v, n) { n &= 31; v = u32(v); return n === 0 ? v : u32((v << n) | (v >>> (32 - n))); }
function reverseBits(v) { let r = 0; for (let i = 0; i < 8; i++) r = (r << 1) | ((v >>> i) & 1); return r & 0xff; }
const MASK64 = (1n << 64n) - 1n;
function ror64(v, n) { n = BigInt(n) & 63n; v &= MASK64; return n === 0n ? v : ((v >> n) | (v << (64n - n))) & MASK64; }
function rol64(v, n) { n = BigInt(n) & 63n; v &= MASK64; return n === 0n ? v : ((v << n) | (v >> (64n - n))) & MASK64; }
function readLE64(buf, off) { return buf.readBigUInt64LE(off); }

// ---------- SM3 (GM/T 0004-2012) ----------
function sm3Sum(msg) {
  const h = [0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600, 0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e].map(u32);
  const bitLen = BigInt(msg.length) * 8n;
  const padLen = (64 - ((msg.length + 9) % 64)) % 64;
  const lenBuf = Buffer.alloc(8); lenBuf.writeBigUInt64BE(bitLen);
  const padded = Buffer.concat([msg, Buffer.from([0x80]), Buffer.alloc(padLen), lenBuf]);
  const P0 = (x) => u32(x ^ rol32(x, 9) ^ rol32(x, 17));
  const P1 = (x) => u32(x ^ rol32(x, 15) ^ rol32(x, 23));
  const FF = (j, x, y, z) => j < 16 ? u32(x ^ y ^ z) : u32((x & y) | (x & z) | (y & z));
  const GG = (j, x, y, z) => j < 16 ? u32(x ^ y ^ z) : u32((x & y) | (~x & z));
  const w = new Array(68).fill(0); const wp = new Array(64).fill(0);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = padded.readUInt32BE(off + i * 4);
    for (let j = 16; j < 68; j++) w[j] = u32(P1(u32(w[j - 16] ^ w[j - 9] ^ rol32(w[j - 3], 15))) ^ rol32(w[j - 13], 7) ^ w[j - 6]);
    for (let j = 0; j < 64; j++) wp[j] = u32(w[j] ^ w[j + 4]);
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let j = 0; j < 64; j++) {
      const tj = j < 16 ? 0x79cc4519 : 0x7a879d8a;
      const ss1 = rol32(u32(rol32(a, 12) + e + rol32(tj, j)), 7);
      const ss2 = u32(ss1 ^ rol32(a, 12));
      const tt1 = u32(FF(j, a, b, c) + d + ss2 + wp[j]);
      const tt2 = u32(GG(j, e, f, g) + hh + ss1 + w[j]);
      d = c; c = rol32(b, 9); b = a; a = tt1; hh = g; g = rol32(f, 19); f = e; e = P0(tt2);
    }
    h[0] = u32(h[0] ^ a); h[1] = u32(h[1] ^ b); h[2] = u32(h[2] ^ c); h[3] = u32(h[3] ^ d);
    h[4] = u32(h[4] ^ e); h[5] = u32(h[5] ^ f); h[6] = u32(h[6] ^ g); h[7] = u32(h[7] ^ hh);
  }
  const out = Buffer.alloc(32);
  h.forEach((v, i) => out.writeUInt32BE(v, i * 4));
  return out;
}

// ---------- protobuf varint ----------
function varint(v) {
  v = BigInt(v);
  const out = [];
  while (v > 127n) { out.push(Number((v & 127n) | 128n)); v >>= 7n; }
  out.push(Number(v));
  return Buffer.from(out);
}
const protoKey = (tag, wire) => varint((BigInt(tag) << 3n) | BigInt(wire));
const pbVarint = (tag, value) => Buffer.concat([protoKey(tag, 0), varint(BigInt(value))]);
const pbBytes = (tag, body) => Buffer.concat([protoKey(tag, 2), varint(body.length), body]);
const pbString = (tag, s) => pbBytes(tag, Buffer.from(s, 'utf8'));

// ---------- X-Gorgon ----------
function rc4Gorgon(data, key) {
  const s = new Array(256); for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; s[i] = s[j]; }
  const out = Buffer.alloc(data.length);
  let i = 0; j = 0;
  for (let n = 0; n < data.length; n++) {
    i++;
    const x = s[i & 255];
    j += x;
    const y = s[j & 255];
    s[i & 255] = y;
    out[n] = data[n] ^ s[(y + y) & 255];
  }
  return out;
}
const DEVICE_FLAGS = [0x04, 0x05];
const MEDUSA_SDK_CODE = 0x040a0300;
function xGorgon(query, body, hasBody, khronos, random) {
  const queryMD5 = md5raw(Buffer.from(query, 'utf8'));
  const bodyMD5 = hasBody ? md5raw(body) : Buffer.alloc(16);
  const input = Buffer.concat([queryMD5.subarray(0, 4), bodyMD5.subarray(0, 4), Buffer.alloc(4), le32(MEDUSA_SDK_CODE), be32(khronos)]);
  const key = Buffer.from([0x4a, DEVICE_FLAGS[0], 0x16, (random >>> 8) & 255, 0x47, 0x6c, DEVICE_FLAGS[1], random & 255]);
  const out = rc4Gorgon(input, key);
  for (let i = 0; i < out.length; i++) {
    const value = out[i];
    const swapped = ((value >>> 4) | (value << 4)) & 0xff;
    const next = i + 1 < out.length ? out[i + 1] : out[0];
    out[i] = (0xff ^ (reverseBits((next ^ swapped) & 0xff) ^ 20)) & 0xff;
  }
  return Buffer.concat([Buffer.from([0x84, 0x04, random & 255, (random >>> 8) & 255, DEVICE_FLAGS[0], DEVICE_FLAGS[1]]), out]).toString('hex');
}

// ---------- ARX (Ladon / Helios) ----------
// Cả hai đều là mật mã ARX 34 vòng trên "<ts>-<license>-<aid>"; nửa vòng hai
// dùng rol(a,3), tương đương ror(a,61).
function arxEncryptBlock(a, b, keys) {
  for (const rk of keys) {
    b = (rk ^ ((a + ror64(b, 8)) & MASK64)) & MASK64;
    a = (b ^ ror64(a, 61)) & MASK64;
  }
  return [a, b];
}
function pkcs7(data) {
  const pad = 16 - (data.length % 16);
  return Buffer.concat([data, Buffer.alloc(pad, pad)]);
}
const APP_ID = '8662';
const LADON_LICENSE = '1611921764';
const HELIOS_LICENSE = '646637794';
function ladonKeys(hexAscii) {
  const keys = new Array(34);
  let k = readLE64(hexAscii, 0);
  const pending = [readLE64(hexAscii, 8), readLE64(hexAscii, 16), readLE64(hexAscii, 24)];
  for (let i = 0; i < 34; i++) {
    keys[i] = k;
    const x = ((ror64(pending[0], 8) + k) & MASK64) ^ BigInt(i);
    pending[0] = pending[1]; pending[1] = pending[2]; pending[2] = x;
    k = (x ^ rol64(k, 3)) & MASK64;
  }
  return keys;
}
function xLadon(ts, nonce, aid) {
  const seed = le32(nonce);
  const digest = md5raw(Buffer.concat([seed, Buffer.from(aid, 'utf8')]));
  const keys = ladonKeys(Buffer.from(digest.toString('hex'), 'ascii'));
  const plain = pkcs7(Buffer.from(ts + '-' + LADON_LICENSE + '-' + aid, 'utf8'));
  const out = Buffer.from(plain);
  for (let at = 0; at < out.length; at += 16) {
    const [a, b] = arxEncryptBlock(readLE64(out, at), readLE64(out, at + 8), keys);
    out.writeBigUInt64LE(a, at); out.writeBigUInt64LE(b, at + 8);
  }
  return Buffer.concat([seed, out]).toString('base64');
}
function heliosKeys(words) {
  const table = [words[0]];
  let b0 = words[0]; let b8 = words[1];
  const queue = [words[2], words[3]];
  for (let i = 0; i < 34; i++) {
    let x8 = ((ror64(b8, 8) + b0) & MASK64) ^ BigInt(i);
    queue.push(x8);
    x8 = (x8 ^ ror64(b0, 61)) & MASK64;
    table.push(x8);
    b0 = x8;
    b8 = queue.shift();
  }
  return table.slice(0, 34);
}
function xHelios(ts, random) {
  const seed = md5raw(Buffer.concat([le32(random), Buffer.from(APP_ID, 'utf8')]));
  const ascii = Buffer.from(seed.toString('hex'), 'ascii');
  const words = [0, 8, 16, 24].map((o) => readLE64(ascii, o));
  const keys = heliosKeys(words);
  const text = pkcs7(Buffer.from(ts + '-' + HELIOS_LICENSE + '-' + APP_ID, 'utf8'));
  const out = Buffer.from(text);
  for (let at = 0; at < out.length; at += 16) {
    const [a, b] = arxEncryptBlock(readLE64(out, at), readLE64(out, at + 8), keys);
    out.writeBigUInt64LE(a, at); out.writeBigUInt64LE(b, at + 8);
  }
  return Buffer.concat([le32(random), out]).toString('base64');
}

// ---------- X-Argus (phong bì 551: protobuf -> Simon 64/128 -> đóng khung -> AES-CBC) ----------
const ARGUS_SIGN_KEY = Buffer.from('fc78e0a9657a0c748ce51559903ccf03510e51d3cff232d71343e88a321c5304', 'hex');
const ARGUS_AES_KEY = Buffer.from('d31e3718288a1027baab59f146a09a9c', 'hex');
const ARGUS_AES_IV = Buffer.from('ea180a0336ed352fcd24e4d50018ae54', 'hex');
const ARGUS_MASK = Buffer.from([0xf2, 0xf7, 0xfc, 0xff, 0xf2, 0xf7, 0xfc, 0xff]);
const ARGUS_TAIL = Buffer.from([0xea, 0xfb, 0x2c, 0xfe, 0x85, 0x68, 0x51, 0x91, 0x54]);
function simonKeySchedule() {
  const k = new Array(72).fill(0n);
  for (let i = 0; i < 4; i++) k[i] = readLE64(ARGUS_SIGN_KEY, i * 8);
  const z = 0x3dc94c3a046d678bn;
  for (let i = 4; i < 72; i++) {
    let x = (ror64(k[i - 1], 3) ^ k[i - 3]) & MASK64;
    x = (x ^ ror64(x, 1)) & MASK64;
    k[i] = (((~k[i - 4]) & MASK64) ^ x ^ ((z >> BigInt((i - 4) % 62)) & 1n) ^ 3n) & MASK64;
  }
  return k;
}
function simonEncrypt(plain) {
  const keys = simonKeySchedule();
  const out = Buffer.from(plain);
  for (let at = 0; at + 16 <= out.length; at += 16) {
    let a = readLE64(out, at); let b = readLE64(out, at + 8);
    for (const rk of keys) {
      const nb = (a ^ (rol64(b, 1) & rol64(b, 8)) ^ rol64(b, 2) ^ rk) & MASK64;
      a = b; b = nb;
    }
    out.writeBigUInt64LE(a, at); out.writeBigUInt64LE(b, at + 8);
  }
  return out;
}
function queryValue(query, name) {
  for (const part of query.split('&')) {
    const eq = part.indexOf('=');
    if (eq > 0 && decodeURIComponent(part.slice(0, eq)) === name) return decodeURIComponent(part.slice(eq + 1));
  }
  return '';
}
function xArgus(query, body, ts, nonce) {
  const bodyMD5 = body && body.length ? md5raw(body) : Buffer.alloc(16);
  const bodyHash = sm3Sum(bodyMD5);
  const queryHash = sm3Sum(query === '' ? Buffer.alloc(16) : Buffer.from(query, 'utf8'));
  const aid = queryValue(query, 'aid') || '1967';
  const counters = Buffer.concat([pbVarint(1, 1), pbVarint(2, 1), pbVarint(3, 1), pbVarint(7, 0xc792eccc)]);
  const device = Buffer.concat([pbString(1, 'NX551J'), pbVarint(2, 8196), pbVarint(4, 0x80e0d800)]);
  const bean = Buffer.concat([
    pbVarint(1, 1077940818), pbVarint(2, 2), pbVarint(3, nonce),
    pbString(4, aid), pbString(5, queryValue(query, 'device_id')), pbString(6, LADON_LICENSE),
    pbString(7, queryValue(query, 'version_name')), pbString(8, 'v04.04.05-ov-android'),
    pbVarint(9, 134744640), pbBytes(10, Buffer.alloc(8)), pbVarint(11, 0),
    pbVarint(12, (ts * 2) % 4294967296),
    pbBytes(13, bodyHash.subarray(0, 6)), pbBytes(14, queryHash.subarray(0, 6)),
    pbBytes(15, counters), pbString(16, queryValue(query, 'iid')),
    pbString(20, 'none'), pbVarint(21, 738), pbBytes(23, device), pbVarint(25, 2),
  ]);
  const ciphered = simonEncrypt(pkcs7(bean));
  const frame = Buffer.concat([ARGUS_MASK, ciphered, ARGUS_TAIL]);
  for (let i = ARGUS_MASK.length; i < frame.length; i++) frame[i] ^= ARGUS_MASK[i % ARGUS_MASK.length];
  frame.reverse();
  const padded = pkcs7(Buffer.concat([frame, Buffer.from([0x61, 0x6f])]));
  const c = crypto.createCipheriv('aes-128-cbc', ARGUS_AES_KEY, ARGUS_AES_IV);
  c.setAutoPadding(false);
  const enc = Buffer.concat([c.update(padded), c.final()]);
  return Buffer.concat([Buffer.from([0xf2, 0x81]), enc]).toString('base64');
}

// ---------- ký yêu cầu ----------
function encodeQuery(pairs) { return pairs.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&'); }
const randU32 = () => crypto.randomBytes(4).readUInt32LE(0);
const randU16 = () => crypto.randomBytes(2).readUInt16LE(0);
function signRequestBase(pairs, nowMillis, body) {
  // x-medusa: biến thể field-13 chỉ có 2/16 biến thể đã rõ thuật toán — dời _rticket
  // từng mili-giây (tối đa 256 lần) tới khi rơi vào biến thể tính được, như SDK thật.
  let ticket = nowMillis;
  let query = '';
  let medusaInput = null;
  for (let off = 0; off < 256; off++) {
    ticket = nowMillis + off;
    const kh = Math.floor(ticket / 1000);
    query = encodeQuery([...pairs, ['ts', String(kh)], ['_rticket', String(ticket)]]);
    medusaInput = newMedusaV5Input(query, body, kh);
    if (medusaInput) break;
  }
  if (!medusaInput) throw new Error('medusa: không rơi vào biến thể tính được sau 256 lần dời vé');
  const khronos = Math.floor(ticket / 1000);
  const headers = {
    'Accept': 'application/json; charset=utf-8,application/x-protobuf',
    'x-xs-from-web': '0',
    'x-ss-req-ticket': String(ticket),
    'x-tt-request-tag': 't=0;n=0',
    'sdk-version': '2',
    'passport-sdk-version': '50561',
    'x-vc-bdturing-sdk-version': '3.7.2.cn',
    'x-khronos': String(khronos),
    'x-ladon': be32(khronos).toString('base64'),
    'x-argus': le32(khronos).toString('base64'),
    'x-gorgon': xGorgon(query, body, body != null, khronos, randU16()),
    'x-helios': xHelios(khronos, randU32()),
    'x-tt-dt': '',
  };
  const deviceID = queryValue(query, 'device_id');
  const env = { ...processMedusaEnv(), Device: medusaDeviceOf(query, deviceID) };
  const rnd = { Message: randU32() & 0x7fffffff, Key: randU32() & 0x7fffffff, Packed: randU32() & 0x7fffffff };
  headers['x-medusa'] = assembleMedusaV5(medusaInput, deviceID, env, rnd);
  if (body != null) {
    headers['Content-Type'] = 'application/json; charset=UTF-8';
    headers['x-ss-stub'] = md5raw(body).toString('hex').toUpperCase();
  }
  return { query, headers, ticket };
}
function signPlaybackPOST(pairs, nowMillis, body) {
  const { query, headers, ticket } = signRequestBase(pairs, nowMillis, body);
  headers['x-argus'] = xArgus(query, body, Math.floor(ticket / 1000), randU32());
  headers['x-ladon'] = xLadon(Math.floor(ticket / 1000), randU32(), queryValue(query, 'aid') || '1967');
  delete headers['x-medusa'];
  return { query, headers, ticket };
}

// ---------- spade_a -> khoá CENC ----------
function popcount32(v) { let n = 0; v = u32(v); while (v) { v &= v - 1; n++; } return n; }
function hexDigitVal(c) {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x61 && c <= 0x66) return c - 0x61 + 10;
  if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10;
  return -1;
}
function deriveKey(spadeA) {
  const raw = Buffer.from(String(spadeA).trim(), 'base64');
  if (raw.length < 4) throw new Error('spade_a quá ngắn');
  const marker = raw[0] ^ raw[1] ^ raw[2];
  const prefixLen = marker - 0x30;
  if (prefixLen < 1 || prefixLen > raw.length) throw new Error('spade_a sai định dạng (prefix)');
  const outLen = raw.length - marker + 0x2f;
  if (outLen < 2 || 1 + outLen > raw.length) throw new Error('spade_a sai định dạng (độ dài)');
  const buf = Buffer.from(raw.subarray(1, 1 + outLen));
  const tail = raw.length - prefixLen;
  if (tail - 2 < 0) throw new Error('spade_a sai định dạng (đuôi)');
  const b16 = raw[tail - 2]; const b14 = raw[tail - 1];
  const tag = Buffer.alloc(prefixLen);
  for (let i = 0; i < prefixLen; i++) tag[i] = b14 ^ b16 ^ raw[i + tail];
  const tagText = tag.toString('latin1');
  const v2 = tagText.startsWith('app_v2') || tagText.startsWith('web_v2');
  if (v2) {
    const last = buf.length - 1;
    for (let i = 0; i + 1 < buf.length; i += 2) {
      const t = buf[i]; buf[i] = buf[i + 1]; buf[i + 1] = t;
      if (i === last - 2) break;
    }
  }
  let prev = 0x55; let cur = 0xfa;
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    const term = (-(0x15 + popcount32(i))) & 0xff;
    if (i % 2 === 0) { buf[i] = v2 ? ((cur ^ b) - prev + term) & 0xff : (term + (cur ^ b)) & 0xff; cur = b; }
    else { buf[i] = v2 ? ((prev ^ b) - prev + term) & 0xff : (term + (prev ^ b)) & 0xff; prev = b; }
  }
  const versionLen = hexDigitVal(buf[0]);
  if (versionLen < 1 || versionLen >= outLen) throw new Error('spade_a sai định dạng (version)');
  const keyLen = outLen - versionLen;
  const hexKey = buf.subarray(1, keyLen).toString('latin1');
  if (!hexKey || hexKey.length % 2 !== 0 || ![...hexKey].every((ch) => hexDigitVal(ch.charCodeAt(0)) >= 0)) throw new Error('spade_a sai định dạng (khoá)');
  return hexKey.toLowerCase();
}

// ---------- hằng số app / thiết bị khách ----------
const API_ORIGIN = 'https://api5-normal-sinfonlinea.fqnovel.com';
const REGISTER_ORIGIN = 'https://log5-applog-lq.fqnovel.com';
const PATH_REGISTER = '/service/2/device_register/';
const PATH_SERIES = '/novel/player/video_detail/v1/';
const PATH_PLAYBACK = '/novel/player/video_model/v1/';
const VERSION_NAME = '7.3.9.32';
const VERSION_CODE = '73932';
const DEVICE = { brand: 'Xiaomi', model: '23127PN0CC', osVersion: '14', osApi: 34, build: 'UKQ1.230804.001', resolution: '1200*2670', dpi: 460, channel: 'xiaomi_8662_64' };
function userAgent() {
  return 'com.phoenix.read/' + VERSION_CODE + ' (Linux; U; Android ' + DEVICE.osVersion + '; zh_CN; ' + DEVICE.model + '; Build/' + DEVICE.build + '; Cronet/TTNetVersion:8d40f833 2026-03-03 QuicVersion:21ac1950 2025-11-18)';
}
function uuidFrom(bytes) {
  const id = Buffer.from(bytes);
  id[6] = (id[6] & 0x0f) | 0x40;
  id[8] = (id[8] & 0x3f) | 0x80;
  const hex = id.toString('hex');
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
}
function newProfile() {
  const raw = crypto.randomBytes(72);
  return {
    cdid: uuidFrom(raw.subarray(0, 16)),
    openudid: raw.subarray(16, 24).toString('hex'),
    clientudid: uuidFrom(raw.subarray(24, 40)),
    oaid: uuidFrom(raw.subarray(40, 56)),
    reqId: uuidFrom(raw.subarray(56, 72)),
    deviceId: '', installId: '', ttreq: '', storeRegion: '', storeRegionSrc: '',
  };
}
function deviceQueryPairs(p) {
  return [
    ['iid', p.installId], ['device_id', p.deviceId], ['ac', 'wifi'], ['channel', DEVICE.channel],
    ['aid', APP_ID], ['app_name', 'novelread'], ['cdid', p.cdid],
    ['version_code', VERSION_CODE], ['version_name', VERSION_NAME],
    ['device_platform', 'android'], ['os', 'android'], ['ssmix', 'a'],
    ['device_type', DEVICE.model], ['device_brand', DEVICE.brand], ['language', 'zh'],
    ['os_api', String(DEVICE.osApi)], ['os_version', DEVICE.osVersion],
    ['manifest_version_code', VERSION_CODE], ['resolution', DEVICE.resolution],
    ['dpi', String(DEVICE.dpi)], ['update_version_code', VERSION_CODE],
    ['host_abi', 'arm64-v8a'], ['dragon_device_type', 'phone'], ['pv_player', VERSION_CODE],
    ['compliance_status', '0'], ['need_personal_recommend', '1'], ['player_so_load', '1'],
    ['is_android_pad_screen', '0'], ['openudid', p.openudid],
  ];
}
function anonymousHeaders(p, ticket, headers) {
  headers['User-Agent'] = userAgent();
  headers['x-ss-dp'] = APP_ID;
  headers['lc'] = '101';
  headers['x-reading-request'] = ticket + '-' + Math.abs(crypto.randomBytes(4).readInt32BE(0) & 0x7fffffff);
  // KHÔNG gửi Cookie: app thật không mang cookie đăng ký sang request API; bản cũ gửi
  // ttreq/store-region/install_id khiến mọi phiên VidHoa trông như cùng một phiên cũ.
  return headers;
}

// ---------- tt-encrypt (phong bì đăng ký thiết bị) ----------
const TT_CONSTANT = Buffer.from('4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58', 'hex');
const TT_PREFIX = Buffer.from('3176c9b6d71579d7e82179c9e7cbde787b54d541bad3b15f2e8fed92293fa25a', 'hex');
function ttEncrypt(input) {
  // Hạt giống phong bì PHẢI ngẫu nhiên mới cho mỗi lần đăng ký (bản cũ dùng hằng số
  // TT_PREFIX cố định cho mọi máy/mọi lần -> máy chủ gom cụm được toàn bộ người dùng
  // VidHoa thành một dấu vân tay; đây là một trong các nguyên nhân cổng phát trả rỗng,
  // theo thí nghiệm đối chứng của dự án hongguo-drama).
  const seed = crypto.randomBytes(32);
  const prefixHash = crypto.createHash('sha512').update(seed).digest();
  const keyIV = crypto.createHash('sha512').update(Buffer.concat([prefixHash, TT_CONSTANT])).digest();
  const digest = crypto.createHash('sha512').update(input).digest();
  let plain = Buffer.concat([digest, input]);
  const padding = 16 - (plain.length % 16);
  plain = Buffer.concat([plain, Buffer.alloc(padding, padding)]);
  const c = crypto.createCipheriv('aes-128-cbc', keyIV.subarray(0, 16), keyIV.subarray(16, 32));
  c.setAutoPadding(false);
  return Buffer.concat([Buffer.from([0x74, 0x63, 0x05, 0x10, 0x00, 0x00]), seed, Buffer.concat([c.update(plain), c.final()])]);
}
const HEADER_ORDER = ['display_name', 'update_version_code', 'manifest_version_code', 'app_version_minor', 'aid', 'channel', 'package', 'app_version', 'version_code', 'os', 'os_version', 'os_api', 'device_model', 'device_brand', 'device_manufacturer', 'cpu_abi', 'language', 'timezone', 'access', 'region', 'tz_name', 'tz_offset', 'cdid', 'openudid', 'clientudid', 'ipv6_list', 'sim_serial_number', 'oaid', 'oaid_may_support', 'req_id', 'device_platform', 'guest_mode', 'is_system_app', 'sdk_flavor', 'device_id', 'install_id'];
function orderedStringify(obj, order) {
  const keys = []; const seen = new Set();
  for (const k of order) if (k in obj) { keys.push(k); seen.add(k); }
  for (const k of Object.keys(obj).sort()) if (!seen.has(k)) keys.push(k);
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + JSON.stringify(obj[k])).join(',') + '}';
}
function buildRegisterBody(p, nowMs) {
  const header = {
    display_name: '红果免费短剧', update_version_code: 73932, manifest_version_code: 73932,
    app_version_minor: VERSION_NAME, aid: 8662, channel: DEVICE.channel, package: 'com.phoenix.read',
    app_version: VERSION_NAME, version_code: 73932, os: 'Android', os_version: DEVICE.osVersion,
    os_api: DEVICE.osApi, device_model: DEVICE.model, device_brand: DEVICE.brand,
    device_manufacturer: DEVICE.brand, cpu_abi: 'arm64-v8a', language: 'zh', timezone: 8,
    access: 'wifi', region: 'CN', tz_name: 'Asia/Shanghai', tz_offset: 28800,
    cdid: p.cdid, openudid: p.openudid, clientudid: p.clientudid,
    ipv6_list: [], sim_serial_number: [], oaid_may_support: false,
    req_id: p.reqId, device_platform: 'android', guest_mode: 0, is_system_app: 0,
    sdk_flavor: 'china', device_id: '0', install_id: '0',
    sdk_version: '3.7.0-rc.34-fanqie-xiaoshuo', sdk_target_version: 33,
    carrier: 'CHINA MOBILE', mcc_mnc: '46000', rom: DEVICE.build, rom_version: DEVICE.build,
    pre_installed_channel: DEVICE.channel,
  };
  const headerJson = orderedStringify(header, HEADER_ORDER);
  const plain = '{"magic_tag":"ss_app_log","header":' + headerJson + ',"_gen_time":' + nowMs + '}';
  return ttEncrypt(zlib.gzipSync(Buffer.from(plain, 'utf8')));
}

// ---------- HTTP ----------
let logFn = () => {};
let profile = null;
let dataBaseDir = '';
// Vòng đời danh tính (theo kiến trúc hongguo-drama, thực chứng 2026): danh tính khách
// chỉ sống trong BỘ NHỚ của phiên chạy app — mở app là đăng ký mới một lần, dùng chung
// cho mọi request; KHÔNG ghi đĩa dùng vô hạn, KHÔNG gửi lại cookie của lần đăng ký.
// Bản cũ ghi đĩa + dùng lại vô thời hạn + gửi cookie ttreq/store-region bị cổng phát
// gom cờ -> trả rỗng.
function init(opts) {
  if (opts.logger) logFn = opts.logger;
  if (opts.profilePath) dataBaseDir = path.dirname(opts.profilePath);
}
function saveProfile() { /* không còn ghi đĩa — giữ hàm rỗng cho tương thích */ }
async function httpRaw(method, url, headers, body, timeoutMs) {
  const resp = await fetch(url, { method, headers, body, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs || 30000) });
  const buf = Buffer.from(await resp.arrayBuffer());
  const cookies = {};
  const setCookies = resp.headers.getSetCookie ? resp.headers.getSetCookie() : [];
  for (const sc of setCookies) {
    const pair = sc.split(';')[0];
    const eq = pair.indexOf('=');
    if (eq > 0) cookies[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return { status: resp.status, body: buf, cookies };
}
function isEmptyBodyErr(e) { return /empty body/.test(e.message || ''); }
function checkBusiness(raw, label) {
  const text = raw.toString('utf8');
  if (!text.trim()) { const err = new Error(label + ': empty body'); err.emptyBody = true; throw err; }
  let env;
  try { env = JSON.parse(text); } catch (_) { throw new Error(label + ': phản hồi không phải JSON'); }
  const code = env.code != null ? String(env.code) : '';
  if (code && code !== '0') throw new Error(label + ': mã lỗi ' + code + ' ' + (env.message || ''));
  return env;
}
async function registerDevice(p) {
  const body = buildRegisterBody(p, Date.now());
  const url = REGISTER_ORIGIN + PATH_REGISTER + '?req_id=' + encodeURIComponent(p.reqId) + '&tt_data=a';
  const headers = {
    'User-Agent': userAgent(),
    'Content-Type': 'application/octet-stream;tt-data=a',
    'log-encode-type': 'gzip',
    'sdk-version': '2',
    'passport-sdk-version': '5051452',
    'x-vc-bdturing-sdk-version': '4.0.3.cn',
    'x-ss-dp': APP_ID,
    'X-SS-STUB': md5raw(body).toString('hex').toUpperCase(),
  };
  const r = await httpRaw('POST', url, headers, body, 60000);
  if (r.status < 200 || r.status >= 300) throw new Error('Đăng ký thiết bị khách: HTTP ' + r.status);
  const env = JSON.parse(r.body.toString('utf8'));
  const did = String(env.device_id_str != null ? env.device_id_str : (env.device_id != null ? env.device_id : ''));
  const iid = String(env.install_id_str != null ? env.install_id_str : (env.install_id != null ? env.install_id : ''));
  if (!did || did === '0' || !iid || iid === '0') throw new Error('Đăng ký thiết bị khách không trả về mã thiết bị');
  p.deviceId = did; p.installId = iid;
  return p;
}
async function ensureDevice() {
  if (profile && profile.deviceId) return profile;
  profile = newProfile();
  await registerDevice(profile);
  logFn({ kind: 'hg-api-device', device: profile.deviceId });
  return profile;
}
let lastRotateAt = 0;
async function rotateDeviceOnce() {
  profile = newProfile();
  await registerDevice(profile);
  lastRotateAt = Date.now();
  logFn({ kind: 'hg-api-device-rotated', device: profile.deviceId });
  return profile;
}
// Kỷ luật danh tính mới: một lần lấy dữ liệu dùng ĐÚNG 1 danh tính. "Rỗng là đổi
// thiết bị ngay" (bản cũ: 1 tập đốt tới 6 đăng ký) bị cộng đồng gọi là "bão đăng ký"
// khuếch đại kiểm soát rủi ro. Việc quét nhiều route và đổi danh tính tối đa 1 lần
// (cách >= 30 giây) nằm ở getEpisodeStream.
async function withIdentity(fn) {
  const p = await ensureDevice();
  return fn(p);
}

// ---------- gọi API chi tiết bộ + mô hình phát ----------
async function fetchSeriesDetailApi(p, seriesId) {
  const body = Buffer.from(JSON.stringify({
    biz_param: { caller_scene: 'single_col', detail_page_version: 0, from_video_id: '', need_all_video_definition: false, need_mp4_align: false, source: 4, video_id_type: 1 },
    series_id: String(seriesId),
  }), 'utf8');
  const ticket = Date.now();
  const { query, headers, ticket: realTicket } = signRequestBase(deviceQueryPairs(p), ticket, body);
  const r = await httpRaw('POST', API_ORIGIN + PATH_SERIES + '?' + query, anonymousHeaders(p, realTicket, headers), body, 30000);
  if (r.status < 200 || r.status >= 300) throw new Error('video_detail: HTTP ' + r.status);
  const env = checkBusiness(r.body, 'video_detail');
  const vd = env.data && env.data.video_data;
  if (!vd) throw new Error('video_detail: thiếu video_data');
  const list = vd.video_list || [];
  let min = Infinity;
  for (const e of list) if (typeof e.vid_index === 'number' && e.vid_index < min) min = e.vid_index;
  const shift = min === 0 ? 1 : 0;
  const episodes = list.map((e) => ({ n: (e.vid_index || 0) + shift, id: String(e.vid), duration: e.duration || 0, cover: e.episode_cover || e.cover || '' }))
    .filter((e) => e.id && e.n >= 1).sort((a, b) => a.n - b.n);
  logFn({ kind: 'hg-api-detail', series: String(seriesId), eps: episodes.length });
  return { title: vd.series_title || '', episodes };
}
function decodePlaybackBase64(value) {
  const v = String(value).trim().replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  return Buffer.from(v.replaceAll('-', '+').replaceAll('_', '/'), 'base64');
}
function playbackURL(value, seed) {
  value = String(value || '').trim();
  if (value.startsWith('https://') || value.startsWith('http://')) return value;
  let raw;
  try { raw = decodePlaybackBase64(value); } catch (_) { return ''; }
  if (!raw.length) return '';
  let buf = raw;
  if (raw[0] === 0xa8) {
    if (raw.length < 20 || raw[2] !== 1 || raw[3] !== 0 || (raw.length - 4) % 16 !== 0) return '';
    const seedBytes = decodePlaybackBase64(seed || '');
    if (!seedBytes.length) return '';
    const constants = Buffer.from('4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58', 'hex');
    const first = crypto.createHash('sha512').update(seedBytes).digest();
    const key = crypto.createHash('sha512').update(Buffer.concat([first, constants])).digest();
    const d = crypto.createDecipheriv('aes-128-cbc', key.subarray(0, 16), key.subarray(16, 32));
    d.setAutoPadding(false);
    let plain = Buffer.concat([d.update(raw.subarray(4)), d.final()]);
    const padding = plain[plain.length - 1];
    if (padding > 0 && padding <= 16) plain = plain.subarray(0, plain.length - padding);
    buf = plain;
  }
  const decoded = buf.toString('utf8').replace(/\0+$/, '').trim();
  return decoded.startsWith('http') ? decoded : '';
}
async function fetchPlaybackApi(p, episodeId) {
  const body = Buffer.from(JSON.stringify({
    biz_param: { need_all_video_definition: true, video_id_type: 0, video_platform: 3 },
    video_id: String(episodeId),
  }), 'utf8');
  const ticket = Date.now();
  const { query, headers, ticket: realTicket } = signPlaybackPOST(deviceQueryPairs(p), ticket, body);
  const r = await httpRaw('POST', API_ORIGIN + PATH_PLAYBACK + '?' + query, anonymousHeaders(p, realTicket, headers), body, 30000);
  if (r.status < 200 || r.status >= 300) throw new Error('video_model: HTTP ' + r.status);
  const env = checkBusiness(r.body, 'video_model');
  const data = env.data || {};
  let modelRaw = data.video_model;
  if (!modelRaw && data[episodeId]) modelRaw = data[episodeId].video_model;
  if (!modelRaw && data['1004'] && data['1004'][episodeId]) modelRaw = data['1004'][episodeId].video_model;
  if (!modelRaw) throw new Error('video_model: không thấy mô hình phát trong phản hồi');
  const model = typeof modelRaw === 'string' ? JSON.parse(modelRaw) : modelRaw;
  const seed = model.key_seed || '';
  let items = [];
  const vl = model.video_list;
  if (Array.isArray(vl)) items = vl;
  else if (vl && typeof vl === 'object') items = Object.keys(vl).sort().map((k) => ({ definition: k, ...vl[k] }));
  let audioUrl = '';
  if (!items.length && model.dynamic_video) {
    items = model.dynamic_video.dynamic_video_list || [];
    const audios = model.dynamic_video.dynamic_audio_list || [];
    if (audios.length) audioUrl = playbackURL(audios[0].main_url, seed);
  }
  const streams = [];
  let keyMaterial = '';
  for (const it of items) {
    const meta = it.video_meta || {};
    let url = '';
    for (const cand of [it.main_url, it.backup_url, it.backup_url_1, it.backup_url_2]) {
      if (!cand) continue;
      const dec = playbackURL(cand, seed);
      if (dec) { url = dec; break; }
    }
    let encInfo = it.encrypt_info;
    if (typeof encInfo === 'string') { try { encInfo = JSON.parse(encInfo); } catch (_) { encInfo = null; } }
    let spade = '';
    if (encInfo && encInfo.spade_a) spade = encInfo.spade_a;
    if (!spade && it.spade_a) spade = it.spade_a;
    if (!keyMaterial && spade) keyMaterial = spade;
    streams.push({
      url,
      definition: meta.definition || it.definition || '',
      codec: meta.codec_type || it.codec_type || '',
      width: meta.vwidth || it.vwidth || 0,
      height: meta.vheight || it.vheight || 0,
      size: meta.size || it.size || 0,
      protected: !!(spade || (encInfo && (encInfo.encrypt || encInfo.kid)) || it.kid || it.gear_des_key),
    });
  }
  const usable = streams.filter((s) => s.url);
  if (!usable.length) throw new Error('video_model: không có luồng nào dùng được');
  return { duration: model.video_duration || 0, keyMaterial, streams: usable, audioUrl };
}

// ---------- điểm vào cho app ----------
const detailCache = new Map();
async function getSeriesEpisodes(seriesId) {
  if (detailCache.has(seriesId)) return detailCache.get(seriesId);
  const d = await withIdentity((p) => fetchSeriesDetailApi(p, seriesId));
  detailCache.set(seriesId, d);
  return d;
}
function pickStream(streams) {
  const ok = streams.filter((s) => !/bytevc2/i.test(s.codec || ''));
  const pool = ok.length ? ok : streams;
  const avc = pool.filter((s) => /avc1|h264/i.test(s.codec || ''));
  const pref = avc.length ? avc : pool;
  return pref.slice().sort((a, b) => (b.height - a.height) || (b.size - a.size))[0];
}
// ---------- kênh SDK (helper hongguo-sdk-playback) ----------
// Khi cả 7 route API đều bị cổng phát trả rỗng (đợt chặn diện rộng), đường duy nhất
// còn lấy được mô hình phát là helper SDK: nó chạy lõi vân tay SDK thật, đổi SDI
// token rồi mới xin phát — chính là kênh cứu của dự án hongguo-drama. Giao thức gọi:
//   hongguo-sdk-playback --videos <vid,...> --cache <thư mục>
//   -> stdout JSON { ok:true, models:{ <vid>: <video_model> }, userAgent }
function sdkHelperCandidates() {
  const dir = process.platform === 'win32' ? 'win32-x64' : 'darwin-' + process.arch;
  const bin = process.platform === 'win32' ? 'hongguo-sdk-playback.exe' : 'hongguo-sdk-playback';
  const out = [];
  if (process.resourcesPath) out.push(path.join(process.resourcesPath, 'sdk-playback', bin));
  out.push(path.join(__dirname, '..', '..', '..', 'build', 'sdk-playback', dir, bin));
  if (dataBaseDir) out.push(path.join(dataBaseDir, 'sdk-playback', bin));
  return out;
}
function sdkHelperPath() {
  for (const c of sdkHelperCandidates()) { try { if (fs.statSync(c).isFile()) return c; } catch (_) {} }
  return '';
}
async function fetchViaSdk(episodeId) {
  // Kênh JS thuần là đường chính (mọi nền tảng, không cần file phụ); helper
  // nhị phân chỉ còn là đường dự phòng trên máy nào còn có nó (Mac cũ).
  try { return await fetchViaSdkJs(episodeId); } catch (jsErr) {
    logFn({ kind: 'hg-sdk-js-fail', ep: String(episodeId), err: String((jsErr && jsErr.message) || jsErr).slice(0, 160) });
    const exe = process.env.VIDHOA_SDK_FORCE_JS ? '' : sdkHelperPath();
    if (!exe) throw jsErr;
    try { return await fetchViaSdkBinary(exe, episodeId); } catch (_) { throw jsErr; }
  }
}
async function fetchViaSdkBinary(exe, episodeId) {
  const cacheDir = path.join(dataBaseDir || os.tmpdir(), 'hongguo-sdk-cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  const stdout = await new Promise((resolve, reject) => {
    execFile(exe, ['--videos', String(episodeId), '--cache', cacheDir], { timeout: 150000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, out, stderr) => {
      if (err) { const d = String(stderr || err.message || '').replace(/\s+/g, ' ').slice(-200); const e2 = new Error('Helper SDK lỗi: ' + d); e2.sdkFail = true; reject(e2); return; }
      resolve(String(out || ''));
    });
  });
  let payload = null;
  try { payload = JSON.parse(stdout); } catch (_) { throw new Error('Helper SDK trả dữ liệu không đọc được'); }
  if (!payload || payload.ok !== true || !payload.models || !payload.models[String(episodeId)]) throw new Error('Helper SDK không lấy được mô hình phát của tập này');
  logFn({ kind: 'hg-api-sdk', ep: String(episodeId) });
  const pb = parsePlaybackModel({ data: { video_model: payload.models[String(episodeId)] } }, String(episodeId));
  // Helper trả kèm User-Agent của phiên SDK — CDN app kiểm tra đúng UA này khi tải
  // file (thiếu/sai là HTTP 403), phải truyền theo luồng xuống tận bước tải.
  pb.ua = typeof payload.userAgent === 'string' ? payload.userAgent : '';
  return pb;
}

// ---------- kênh SDK bằng JS thuần (dùng khi máy không có helper nhị phân) ----------
// Cùng một luồng giao thức mà helper hongguo-sdk-playback thực thi, cài lại
// bằng JS trên nền các nguyên liệu ký đã có trong file này: đăng ký thiết bị
// khách (kèm cookie đăng ký) -> vật liệu SDK nhúng sẵn trong file -> đổi SDI
// token qua cổng metasec -> xin phát trên sinfonlineb với token trong medusa.
// Điểm khác duy nhất so với helper: proof trường 13 chỉ tính được biến thể
// 5/12 nên ta dời _rticket từng mili-giây cho tới khi rơi vào biến thể tính
// được — cùng mẹo các route API V5 đang dùng (signV5WithPairs).
const SDK_APK_URL = 'https://lf9-apk.ugapk.cn/package/apk/novelread/12267_74532/novelread_69321526a_v12267_74532_46e0_1794485793.apk?v=1794485793';
const SDK_APK_SIZE = 156400488;
const SDK_PARTS = {
  image: { start: 115882007, size: 1497823, packedSha: '3839797f0a1e0ef6c604d639d0054a527b99ed1fa6aa9ecd2e80a9d87c8d133f', outSize: 4501136, sha: 'c6831ab265a0cb76dacfa3b7041e9ea0f706490106a74e12f39058671cc14fe3' },
  config: { start: 68002997, size: 3914490, packedSha: 'e7c9cc2356ed194f4971c9f45687425d8dd7a2c445266a5a6f4fc3947417872d', outSize: 304, sha: '584a01183f1e6783326bff49d4f1319f33fcce678afb93ca0dc8b60a56b65855', dexSize: 10367780, cutAt: 1918408 },
};
const SDK_VERSION_STR = 'v04.10.03-ml-android';
const SDK_CODE_NUM = 0x040a0300;
const SDK_LICENSE = '646637794';
const SDK_GET_TOKEN_URL = 'https://mssdk.zijieapi.com/sdi/get_token';
const SDK_PLAYBACK_URL = 'https://api5-normal-sinfonlineb.fqnovel.com/novel/player/multi_video_model/player/v1';
const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sha1Raw = (buf) => crypto.createHash('sha1').update(buf).digest();
function sdkPyQuote(s) {
  return encodeURIComponent(String(s)).replace(/!/g, '%21').replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29');
}
function sdkUrlEncode(pairs) { return pairs.map(([k, v]) => sdkPyQuote(k) + '=' + sdkPyQuote(v)).join('&'); }
// --- protobuf: ghi theo đúng ngữ nghĩa bản tham chiếu (số nguyên là varint
// thô — người gọi tự zigzag; chuỗi/byte rỗng bị bỏ qua) ---
function sdkField(tag, v) {
  if (typeof v === 'number' || typeof v === 'bigint') return pbVarint(tag, v);
  if (typeof v === 'string') { if (!v) return null; return pbString(tag, v); }
  if (Buffer.isBuffer(v)) { if (!v.length) return null; return pbBytes(tag, v); }
  if (v && typeof v === 'object' && typeof v.f === 'number') {
    const b = Buffer.alloc(4); b.writeFloatLE(v.f);
    return Buffer.concat([protoKey(tag, 5), b]);
  }
  throw new Error('sdkField: kiểu không hỗ trợ');
}
function sdkMsg(fields) {
  const parts = [];
  for (const [tag, v] of fields) { const f = sdkField(tag, v); if (f) parts.push(f); }
  return Buffer.concat(parts);
}
function sdkWireParse(data, limit) {
  const max = limit || 131072;
  if (!Buffer.isBuffer(data) || data.length > max) throw new Error('sdk-wire: dữ liệu quá cỡ');
  const rows = [];
  let cur = 0;
  const readVar = () => {
    let result = 0n; let shift = 0n;
    for (let i = 0; i < 10; i++) {
      if (cur >= data.length) throw new Error('sdk-wire: varint cụt');
      const byte = data[cur++];
      if (i === 9 && byte > 1) throw new Error('sdk-wire: varint tràn');
      result |= BigInt(byte & 127) << shift; shift += 7n;
      if (byte < 128) return result;
    }
    throw new Error('sdk-wire: varint hỏng');
  };
  while (cur < data.length) {
    const tag = readVar();
    const number = Number(tag >> 3n); const wire = Number(tag & 7n);
    if (number < 1 || number >= (1 << 29)) throw new Error('sdk-wire: trường lạ');
    let value;
    if (wire === 0) value = readVar();
    else if (wire === 1) { if (data.length - cur < 8) throw new Error('sdk-wire: cụt 64-bit'); value = data.subarray(cur, cur + 8); cur += 8; }
    else if (wire === 2) { const size = Number(readVar()); if (size > data.length - cur) throw new Error('sdk-wire: cụt bytes'); value = data.subarray(cur, cur + size); cur += size; }
    else if (wire === 5) { if (data.length - cur < 4) throw new Error('sdk-wire: cụt 32-bit'); value = data.subarray(cur, cur + 4); cur += 4; }
    else throw new Error('sdk-wire: wire type lạ');
    rows.push([number, wire, value]);
    if (rows.length > 512) throw new Error('sdk-wire: quá nhiều trường');
  }
  return rows;
}
const zigzagN = (v) => { const b = BigInt(v); return (b << 1n) ^ (b >> 63n); };
// --- RC4 thuần (cho giải mã cấu hình SDK) ---
function sdkRc4(key, data) {
  const s = new Array(256); for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; const t = s[i]; s[i] = s[j]; s[j] = t; }
  const out = Buffer.alloc(data.length);
  let a = 0; let b = 0;
  for (let n = 0; n < data.length; n++) {
    a = (a + 1) & 255; b = (b + s[a]) & 255;
    const t = s[a]; s[a] = s[b]; s[b] = t;
    out[n] = data[n] ^ s[(s[a] + s[b]) & 255];
  }
  return out;
}
// --- CRC-16 đúng họ binascii.crc_hqx (đa thức 0x1021, MSB trước) ---
function sdkCrc16(data, init) {
  let crc = (init || 0) & 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let k = 0; k < 8; k++) crc = ((crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1)) & 0xffff;
  }
  return crc;
}
// --- XTEA dạng chuỗi CBC của codec SDI ---
function sdkXteaChain(data, key, nonce, decrypt) {
  if (!data.length || data.length % 8) throw new Error('sdk-xtea: khối không chẵn 8');
  const kw = [key.readUInt32BE(0), key.readUInt32BE(4), key.readUInt32BE(8), key.readUInt32BE(12)];
  const cycles = 32 + 8 * (nonce.readUInt32LE(0) % 5);
  let previous = Buffer.concat([nonce, le32(0x20200427)]);
  const out = Buffer.alloc(data.length);
  for (let off = 0; off < data.length; off += 8) {
    const source = data.subarray(off, off + 8);
    let block;
    if (decrypt) block = Buffer.from(source);
    else { block = Buffer.alloc(8); for (let i = 0; i < 8; i++) block[i] = source[i] ^ previous[i]; }
    const words = [block.readUInt32BE(0), block.readUInt32BE(4)];
    if (!decrypt) {
      for (let s = 0; s < cycles * 2; s++) {
        const target = s & 1;
        const total = (Math.floor((s + 1) / 2) * 0x9e3779b9) % 4294967296;
        const other = words[1 - target];
        const a = (((other << 4) ^ (other >>> 5)) + other) >>> 0;
        const mix = (a ^ ((total + kw[(total >>> (11 * target)) & 3]) % 4294967296)) >>> 0;
        words[target] = (words[target] + mix) >>> 0;
      }
    } else {
      for (let s = cycles * 2 - 1; s >= 0; s--) {
        const target = s & 1;
        const total = (Math.floor((s + 1) / 2) * 0x9e3779b9) % 4294967296;
        const other = words[1 - target];
        const a = (((other << 4) ^ (other >>> 5)) + other) >>> 0;
        const mix = (a ^ ((total + kw[(total >>> (11 * target)) & 3]) % 4294967296)) >>> 0;
        words[target] = (words[target] - mix) >>> 0;
      }
    }
    const transformed = Buffer.alloc(8);
    transformed.writeUInt32BE(words[0], 0); transformed.writeUInt32BE(words[1], 4);
    if (decrypt) {
      for (let i = 0; i < 8; i++) out[off + i] = transformed[i] ^ previous[i];
      previous = Buffer.from(source);
    } else {
      transformed.copy(out, off);
      previous = transformed;
    }
  }
  return out;
}
function sdkSdiEncrypt(plaintext, common, inner, nonce, entropyByte) {
  const compressed0 = zlib.deflateSync(plaintext);
  const compressed = Buffer.concat([Buffer.from([0x78, 0x01]), compressed0.subarray(2)]);
  const container = Buffer.concat([le32(plaintext.length), compressed]);
  const extra = (8 - (container.length % 8)) % 8;
  const position = 1 + (((extra - 1) % 4) + 4) % 4;
  const frame = Buffer.alloc(container.length + 8 + extra);
  frame[0] = (entropyByte & 0xf8) | extra;
  container.copy(frame, position);
  const crcOffset = position >= 3 ? 1 : position + container.length;
  frame.writeUInt16BE(sdkCrc16(container, 0), crcOffset);
  const encrypted = sdkXteaChain(frame, inner, nonce, false);
  const wrapped = Buffer.concat([Buffer.from([encrypted[0] ^ 3]), encrypted, nonce]);
  const padLen = 16 - (wrapped.length % 16);
  const padded = Buffer.concat([wrapped, Buffer.alloc(padLen, padLen)]);
  const cipher = crypto.createCipheriv('aes-128-cbc', common.subarray(0, 16), common.subarray(16, 32));
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(padded), cipher.final()]);
}
function sdkSdiDecrypt(ciphertext, common, inner, isResponse) {
  if (!ciphertext.length || ciphertext.length % 16) throw new Error('sdk-sdi: bản mã lẻ');
  const decipher = crypto.createDecipheriv('aes-128-cbc', common.subarray(0, 16), common.subarray(16, 32));
  decipher.setAutoPadding(false);
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const padLen = padded[padded.length - 1];
  if (padLen < 1 || padLen > 16) throw new Error('sdk-sdi: đệm hỏng');
  const wrapped = padded.subarray(0, padded.length - padLen);
  if (wrapped.length < 13 || (wrapped.length - 5) % 8 || (wrapped[0] ^ wrapped[1]) !== 3) throw new Error('sdk-sdi: khung ngoài hỏng');
  const frame = sdkXteaChain(wrapped.subarray(1, wrapped.length - 4), inner, wrapped.subarray(wrapped.length - 4), true);
  const extra = frame[0] & 7;
  const length = frame.length - 8 - extra;
  const position = 1 + (((extra - 1) % 4) + 4) % 4;
  if (length < 4) throw new Error('sdk-sdi: khung trong hỏng');
  const container = frame.subarray(position, position + length);
  if (!isResponse) {
    const crcOffset = position >= 3 ? 1 : position + length;
    if (frame.readUInt16BE(crcOffset) !== sdkCrc16(container, 0)) throw new Error('sdk-sdi: CRC lệch');
  }
  const expectedSize = container.readUInt32LE(0);
  if (expectedSize > 65536) throw new Error('sdk-sdi: đáp quá lớn');
  const value = zlib.inflateSync(container.subarray(4));
  if (value.length !== expectedSize) throw new Error('sdk-sdi: cỡ giải nén lệch');
  return value;
}
function sdkExchangeRequest(plaintext, milliseconds, common, inner) {
  const ciphertext = sdkSdiEncrypt(plaintext, common, inner, crypto.randomBytes(4), crypto.randomBytes(1)[0]);
  return sdkMsg([[1, zigzagN(0x20200422)], [2, 2], [3, 2], [4, ciphertext], [5, zigzagN(milliseconds)]]);
}
function sdkExchangeResponse(packet, common, inner) {
  const fields = {};
  for (const [number, wire, value] of sdkWireParse(packet, 131072 * 2)) {
    if (number === 1 || number === 2) {
      if (wire !== 0) throw new Error('sdk-exchange: header hỏng');
      if (number in fields && fields[number] !== value) throw new Error('sdk-exchange: header trùng');
    } else if (number === 3) {
      if (wire !== 0) throw new Error('sdk-exchange: status hỏng');
    } else if (number === 6) {
      if (wire !== 2 || number in fields) throw new Error('sdk-exchange: bản mã hỏng');
    } else continue;
    fields[number] = value;
  }
  if (fields[1] !== zigzagN(0x20120312) || fields[2] !== 2n) throw new Error('sdk-exchange: header lạ');
  if (!(6 in fields)) {
    if (3 in fields) { const code = fields[3]; throw new Error('sdk-exchange-refused:' + String((code >> 1n) ^ (-(code & 1n)))); }
    throw new Error('sdk-exchange: thiếu bản mã');
  }
  const decoded = sdkSdiDecrypt(fields[6], common, inner, true);
  const result = {};
  for (const [number, wire, value] of sdkWireParse(decoded)) {
    if (number !== 1 && number !== 2) continue;
    if (number in result || wire !== (number === 1 ? 2 : 0)) throw new Error('sdk-exchange: trường phiên hỏng');
    result[number] = value;
  }
  if (!(1 in result) || !(2 in result)) throw new Error('sdk-exchange: phiên thiếu');
  const statusRaw = result[2];
  const status = Number((statusRaw >> 1n) ^ (-(statusRaw & 1n)));
  if (status !== 200 && status !== 202) throw new Error('sdk-session-status:' + status);
  const token = result[1].toString('utf8');
  if (!token || result[1].length > 256 || [...token].some((c) => c.charCodeAt(0) < 33 || c.charCodeAt(0) > 126)) throw new Error('sdk-exchange: token lạ');
  return { token, status };
}
// --- tài nguyên SDK: tải 2 khoảng byte từ APK chính thức, ghim hash ---
async function sdkHttpRange(url, start, end) {
  let current = url;
  for (let hop = 0; hop < 3; hop++) {
    const resp = await fetch(current, { headers: { Range: 'bytes=' + start + '-' + end, 'Accept-Encoding': 'identity' }, redirect: 'manual', signal: AbortSignal.timeout(45000) });
    if ([301, 302, 303, 307, 308].includes(resp.status)) {
      const loc = resp.headers.get('location') || '';
      const u = new URL(loc, current);
      if (u.protocol !== 'https:' || !/(^|\.)(ugapk\.cn|jspcdn\.cn)$/.test(u.hostname)) throw new Error('sdk-assets: chuyển hướng lạ');
      current = u.toString();
      continue;
    }
    if (resp.status !== 206) throw new Error('sdk-assets: HTTP ' + resp.status);
    const range = resp.headers.get('content-range') || '';
    if (range !== 'bytes ' + start + '-' + end + '/' + SDK_APK_SIZE) throw new Error('sdk-assets: Content-Range lệch: ' + range);
    return Buffer.from(await resp.arrayBuffer());
  }
  throw new Error('sdk-assets: quá nhiều chuyển hướng');
}
async function sdkDownloadPart(cacheDir, name, part, fileName) {
  const target = path.join(cacheDir, fileName);
  try {
    const data = fs.readFileSync(target);
    if (data.length === part.outSize && sha256Hex(data) === part.sha) return data;
    throw new Error('sdk-assets: cache hỏng');
  } catch (e) { if (e && /cache hỏng/.test(e.message)) throw e; }
  const packed = await sdkHttpRange(SDK_APK_URL, part.start, part.start + part.size - 1);
  if (packed.length !== part.size || sha256Hex(packed) !== part.packedSha) throw new Error('sdk-assets: gói tải về lệch hash');
  let raw = zlib.inflateRawSync(packed);
  if (part.dexSize) {
    if (raw.length !== part.dexSize) throw new Error('sdk-assets: DEX lệch cỡ');
    raw = raw.subarray(part.cutAt, part.cutAt + part.outSize);
  }
  if (raw.length !== part.outSize || sha256Hex(raw) !== part.sha) throw new Error('sdk-assets: dữ liệu giải nén lệch hash');
  fs.mkdirSync(cacheDir, { recursive: true });
  const tmp = target + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, raw);
  fs.renameSync(tmp, target);
  return Buffer.from(raw);
}
let sdkAssetsCache = null;
async function sdkLoadAssets(cacheDir) {
  if (sdkAssetsCache) return sdkAssetsCache;
  const image = await sdkDownloadPart(cacheDir, 'image', SDK_PARTS.image, 'libmetasec_ml.so');
  const config = await sdkDownloadPart(cacheDir, 'config', SDK_PARTS.config, 'sdk-app-config.encoded');
  sdkAssetsCache = { image, config };
  return sdkAssetsCache;
}
function sdkDecodeConfig(encoded) {
  if (!Buffer.isBuffer(encoded) || encoded.length !== 304) throw new Error('sdk-config: sai cỡ');
  const raw = Buffer.from(encoded.toString('ascii'), 'base64');
  if (raw.length !== 228) throw new Error('sdk-config: khung lạ');
  const nonce = raw.subarray(0, 4);
  const wrapKey = md5raw(Buffer.concat([Buffer.from('8662', 'ascii'), nonce, Buffer.from('8662', 'ascii')]));
  const decipher = crypto.createDecipheriv('aes-128-ecb', wrapKey, null);
  decipher.setAutoPadding(false);
  const padded = Buffer.concat([decipher.update(raw.subarray(4)), decipher.final()]);
  const padLen = padded[padded.length - 1];
  if (padLen < 1 || padLen > 16) throw new Error('sdk-config: đệm hỏng');
  const plain = padded.subarray(0, padded.length - padLen);
  if (plain.length < 9) throw new Error('sdk-config: lõi ngắn');
  const head = plain.subarray(0, 4); const tail = plain.subarray(plain.length - 4);
  let mask = 0;
  for (const b of Buffer.concat([nonce, head, tail])) mask ^= b;
  const streamKey = sha1Raw(Buffer.concat([head, Buffer.from('8662', 'ascii'), nonce]));
  const payload = sdkRc4(streamKey, plain.subarray(4, plain.length - 4));
  const message = Buffer.from([...payload].reverse().map((b) => b ^ mask));
  const found = {};
  for (const [number, wire, item] of sdkWireParse(message)) {
    if (number !== 8) continue;
    if (wire !== 2) throw new Error('sdk-config: entry hỏng');
    const entry = {};
    for (const [sub, subWire, value] of sdkWireParse(item)) {
      if ((sub !== 1 && sub !== 2) || subWire !== 2 || sub in entry) throw new Error('sdk-config: entry lạ');
      entry[sub] = value;
    }
    const name = entry[1] && entry[1].toString('utf8');
    if (name !== 'sign_key' && name !== 'common_key') throw new Error('sdk-config: tên khoá lạ');
    const key = Buffer.from(entry[2].toString('ascii'), 'base64');
    if (key.length !== 32) throw new Error('sdk-config: khoá sai cỡ');
    found[name] = key;
  }
  if (!found.sign_key || !found.common_key) throw new Error('sdk-config: thiếu khoá');
  return { signKey: found.sign_key, commonKey: found.common_key };
}
function sdkReadImage(image) {
  if (!Buffer.isBuffer(image) || image.length !== 4501136 || sha256Hex(image) !== SDK_PARTS.image.sha) throw new Error('sdk-image: ảnh không khớp');
  const inner = Buffer.alloc(16);
  image.copy(inner, 0, 0x66690, 0x66698);
  for (let i = 0; i < 8; i++) inner[8 + i] = image[0x9d08c + i] ^ image[0x9d118 + i];
  return {
    frame: Buffer.from(image.subarray(0x665f0, 0x66600)),
    subs: Buffer.from(image.subarray(0xffcf9, 0x1000f9)),
    innerKey: inner,
    sentinel: image.subarray(0x66c44, 0x66c4c).toString('ascii'),
  };
}
// Vật liệu SDK nhúng sẵn: giải ra từ đúng 2 file đã ghim hash của SDK thật
// (libmetasec_ml.so + sdk-app-config.encoded trong APK chính thức bản 74532,
// kiểm chứng SHA-256 khớp tuyệt đối). Khung/bảng thế/sentinel vốn đã nằm trong
// file này từ trước (PB_MAGIC / PLAYBACK_V5_SBOX / NOT_SET — kiểm chứng trùng
// byte với thư viện thật); ở đây chỉ thêm 3 khoá còn thiếu. Nhúng sẵn thay vì
// tải lúc chạy vì link APK gốc đã bị gỡ (404) chỉ sau vài tuần — để app phụ
// thuộc vào nó là người dùng lại hỏng theo. sdkLoadAssets/sdkDecodeConfig/
// sdkReadImage ở trên giữ lại làm đường đối chiếu khi cần trích lại vật liệu.
const SDK_EMBEDDED = {
  signKey: 'b23c2a470a20d105dc3f8c4438f8272ed46d6c89ffdcdedd5108698d26e9489d',
  commonKey: '6fda42c82dc6084103cb078972edb06fa33ceb7a623b8a9d045c773a8602486c',
  innerKey: '782399bdfacedead3230313030343034',
};
let sdkMaterialsCache = null;
async function sdkMaterials(cacheDir) {
  if (sdkMaterialsCache) return sdkMaterialsCache;
  sdkMaterialsCache = {
    keys: { signKey: Buffer.from(SDK_EMBEDDED.signKey, 'hex'), commonKey: Buffer.from(SDK_EMBEDDED.commonKey, 'hex') },
    img: { frame: PB_MAGIC, subs: PLAYBACK_V5_SBOX, innerKey: Buffer.from(SDK_EMBEDDED.innerKey, 'hex'), sentinel: NOT_SET },
  };
  return sdkMaterialsCache;
}
// --- đăng ký thiết bị cho kênh SDK (hồ sơ riêng, có thu hoạch cookie) ---
function ttDecrypt(buf) {
  if (buf.length < 38 || buf[0] !== 0x74 || buf[1] !== 0x63 || buf[2] !== 0x05 || buf[3] !== 0x10) return buf;
  const seed = buf.subarray(6, 38);
  const prefixHash = crypto.createHash('sha512').update(seed).digest();
  const keyIV = crypto.createHash('sha512').update(Buffer.concat([prefixHash, TT_CONSTANT])).digest();
  const decipher = crypto.createDecipheriv('aes-128-cbc', keyIV.subarray(0, 16), keyIV.subarray(16, 32));
  decipher.setAutoPadding(false);
  const plain = Buffer.concat([decipher.update(buf.subarray(38)), decipher.final()]);
  const padLen = plain[plain.length - 1];
  if (padLen < 1 || padLen > 16 || plain.length <= 64 + padLen) throw new Error('tt-decrypt: khung hỏng');
  const data = plain.subarray(64, plain.length - padLen);
  const digest = crypto.createHash('sha512').update(data).digest();
  if (!digest.equals(plain.subarray(0, 64))) throw new Error('tt-decrypt: hash lệch');
  return Buffer.from(data);
}
function sdkBuildRegistration(nowMs) {
  const cdid = uuidFrom(crypto.randomBytes(16));
  const openudid = crypto.randomBytes(8).toString('hex');
  const params = {
    aid: '8662', app_name: 'novelread', channel: 'xiaomi_8662_64',
    version_code: '73932', version_name: '7.3.9.32',
    manifest_version_code: '73932', update_version_code: '73932',
    device_platform: 'android', os: 'android', ssmix: 'a',
    device_type: '23127PN0CC', device_brand: 'xiaomi', os_api: '34', os_version: '14',
    resolution: '1200*2670', dpi: '460', ac: 'wifi', language: 'zh',
    openudid, cdid, tt_data: 'a', _rticket: String(nowMs), ts: String(Math.floor(nowMs / 1000)),
    package: 'com.phoenix.read', first_launch_timestamp: String(Math.floor(nowMs / 1000)),
    last_deeplink_update_version_code: '0', cpu_support64: 'true', host_abi: 'arm64-v8a',
    is_guest_mode: '0', app_type: 'normal', minor_status: '0', appTheme: 'light',
    is_preinstall: '0', need_personal_recommend: '1', is_android_pad: '0',
    is_android_fold: '0', md: '0', cronet_version: '8d40f833_2026-03-03',
    ttnet_version: '4.2.243.31-douyin', use_store_region_cookie: '1',
  };
  const header = {
    access: 'wifi', aid: 8662, app_version: '7.3.9.32', app_version_minor: '',
    apk_first_install_time: nowMs, cdid, channel: params.channel,
    clientudid: uuidFrom(crypto.randomBytes(16)), cpu_abi: 'arm64-v8a', density_dpi: 460,
    device_brand: 'xiaomi', device_category: 'phone', device_manufacturer: 'Xiaomi',
    device_model: 'Xiaomi 14', device_platform: 'android', display_density: 'xxhdpi',
    display_name: '红果短剧', git_hash: 'fe95b95', guest_mode: 0, ipv6_list: [],
    is_system_app: 0, language: 'zh', manifest_version_code: 73932,
    not_request_sender: 0, oaid_may_support: true, openudid, os: 'Android',
    os_api: 34, os_version: '14', package: 'com.phoenix.read', region: 'CN',
    release_build: 'UKQ1.230804.001_1701234567', req_id: uuidFrom(crypto.randomBytes(16)),
    resolution: '2670x1200', rom: 'hyperos', rom_version: 'OS1.0.32.0.UNCCNXM',
    sdk_flavor: 'china', sdk_target_version: 29, sdk_version: '3.7.3-rc.116-douyin',
    sig_hash: 'aea615ab910015038f73c47e45d21466', sim_serial_number: [],
    timezone: 8, tz_name: 'Asia/Shanghai', tz_offset: 28800,
    update_version_code: 73932, version_code: 73932,
    custom: {
      is_android_fold: 0, filter_warn: 0, is_android_pad: 0, client_ipv4: '0.0.0.0',
      web_ua: 'Mozilla/5.0 (Linux; Android 14; Xiaomi 14 Build/UKQ1.230804.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36',
    },
  };
  const payload = JSON.stringify({ magic_tag: 'ss_app_log', header, _gen_time: nowMs });
  const body = ttEncrypt(zlib.gzipSync(Buffer.from(payload, 'utf8')));
  const sortedPairs = Object.keys(params).sort().map((k) => [k, params[k]]);
  const url = 'https://log.snssdk.com/service/2/device_register/?' + sdkUrlEncode(sortedPairs);
  const headers = {
    'Content-Type': 'application/octet-stream;tt-data=a', 'Content-Encoding': 'gzip',
    'Accept-Encoding': 'gzip',
    'User-Agent': 'com.phoenix.read/73932 (Linux; U; Android 14; zh_CN; Xiaomi 14; Build/UKQ1.230804.001; Cronet/TTNetVersion:8d40f833 QuicVersion:462f352c 2026-08-31)',
    Accept: 'application/json; charset=utf-8,application/x-protobuf',
    'X-SS-STUB': md5raw(body).toString('hex').toUpperCase(), 'X-SS-DP': '8662',
    'X-SS-REQ-TICKET': String(nowMs), 'X-Khronos': String(Math.floor(nowMs / 1000)),
    'X-Argus': le32(Math.floor(nowMs / 1000)).toString('base64'),
    'X-TT-Request-Tag': 't=0;n=1', 'Log-Encode-Type': 'gzip', 'Passport-SDK-Version': '60755',
    'Passport-SDK-Settings': 'device_transfer_s_0,device_transfer_ab_1', 'Sdk-Version': '2',
    lc: '102', 'X-TT-Store-Region': 'cn', 'X-TT-Store-Region-Src': 'did',
    'X-VC-Bdturing-SDK-Version': '4.0.3.cn',
  };
  return { url, body, headers, params };
}
async function sdkRegister(cacheDir) {
  const file = path.join(cacheDir, 'device.json');
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    const params = value && value.params;
    if (params && params.aid === '8662' && /^\d+$/.test(String(params.device_id || '')) && /^\d+$/.test(String(params.iid || ''))) {
      return { params, cookies: value.cookies || {} };
    }
  } catch (_) {}
  const { url, body, headers, params } = sdkBuildRegistration(Date.now());
  const r = await httpRaw('POST', url, headers, body, 60000);
  if (r.status !== 200) throw new Error('sdk-register: HTTP ' + r.status);
  let env;
  try {
    const plain = ttDecrypt(r.body);
    env = JSON.parse(zlib.gunzipSync(plain).toString('utf8'));
  } catch (_) {
    try { env = JSON.parse(r.body.toString('utf8')); } catch (e2) { throw new Error('sdk-register: đáp không đọc được'); }
  }
  const deviceId = String(env.device_id_str != null ? env.device_id_str : (env.device_id != null ? env.device_id : ''));
  const iid = String(env.install_id_str != null ? env.install_id_str : (env.install_id != null ? env.install_id : ''));
  if (!/^[1-9]\d{4,29}$/.test(deviceId) || !/^[1-9]\d{4,29}$/.test(iid)) throw new Error('sdk-register: không cấp mã thiết bị');
  const cookies = {};
  for (const name of ['odin_tt', 'ttreq', 'store-region', 'store-region-src']) {
    if (r.cookies && typeof r.cookies[name] === 'string' && r.cookies[name]) cookies[name] = r.cookies[name];
  }
  const ctx = { params: { ...params, device_id: deviceId, iid }, cookies };
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(ctx), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (_) {}
  logFn({ kind: 'hg-sdk-device', device: deviceId });
  return ctx;
}
// --- ký V5 bằng vật liệu SDK ---
function sdkGorgonFlags(queryStr, bodyBuf, seconds, flags) {
  const queryMD5 = md5raw(Buffer.from(queryStr, 'utf8'));
  const bodyMD5 = bodyBuf && bodyBuf.length ? md5raw(bodyBuf) : Buffer.alloc(16);
  const input = Buffer.concat([queryMD5.subarray(0, 4), bodyMD5.subarray(0, 4), Buffer.alloc(4), le32(MEDUSA_SDK_CODE), be32(seconds)]);
  const random = randU16();
  const key = Buffer.from([0x4a, flags[0], 0x16, (random >>> 8) & 255, 0x47, 0x6c, flags[1], random & 255]);
  const out = rc4Gorgon(input, key);
  for (let i = 0; i < out.length; i++) {
    const value = out[i];
    const swapped = ((value >>> 4) | (value << 4)) & 0xff;
    const next = i + 1 < out.length ? out[i + 1] : out[0];
    out[i] = (0xff ^ (reverseBits((next ^ swapped) & 0xff) ^ 20)) & 0xff;
  }
  return Buffer.concat([Buffer.from([0x84, 0x04, random & 255, (random >>> 8) & 255, flags[0], flags[1]]), out]).toString('hex');
}
function sdkCompactCipher(data, key, iv, ts, subs) {
  const word = ts & 3;
  const box = subs.subarray(word * 256, (word + 1) * 256);
  const initial = [0xbbb5de72, 0xd4638d5b, 0x92a5f73b, 0x89f8a1c9][word];
  const con2 = [[2, 0, 3, 1], [1, 3, 2, 0], [3, 2, 1, 0], [2, 3, 1, 0]][word];
  const order = [
    [0, 9, 14, 15, 4, 13, 2, 7, 8, 1, 6, 3, 12, 5, 10, 11],
    [0, 9, 14, 11, 4, 13, 2, 3, 8, 1, 6, 15, 12, 5, 10, 7],
    [0, 9, 14, 3, 4, 13, 2, 15, 8, 1, 6, 11, 12, 5, 10, 7],
    [0, 9, 14, 15, 4, 13, 2, 3, 8, 1, 6, 11, 12, 5, 10, 7],
  ][word];
  const keys = expandAESWith(key, initial, box);
  const wire = [6, 5, 3, 4, 2, 7, 1, 0];
  const compact = [1, 7, 3, 6, 2, 0, 4, 5];
  const plain = Buffer.alloc(32);
  for (let i = 0; i < 31; i++) for (let j = 0; j < 8; j++) {
    const at = i * 8 + j;
    if (at < data.length) plain[i] |= ((data[at] >> wire[j]) & 1) << compact[j];
  }
  plain[31] = 1;
  const first = aesV3Block(box, con2, order, keys, xorBytes(plain.subarray(0, 16), iv));
  const bits = Buffer.concat([first, aesV3Block(box, con2, order, keys, xorBytes(plain.subarray(16, 32), first))]);
  const out = Buffer.from(data);
  for (let i = 0; i < 31; i++) for (let j = 0; j < 8; j++) {
    const at = i * 8 + j;
    if (at < out.length) out[at] = (out[at] & ~(1 << wire[j])) | (((bits[i] >> compact[j]) & 1) << wire[j]);
  }
  return Buffer.concat([Buffer.from([bits[31]]), out]);
}
function sdkEnvelopeV5(message, queryDigest, proof, seconds, keyNonce, frameNonce, signKey, frame, prefix, subs) {
  const { hash, seed } = keyHash(signKey, keyNonce);
  const transformed = Buffer.concat([prefix, xmxor(message, hash)]);
  transformed.reverse();
  for (let i = 0; i < transformed.length; i++) transformed[i] ^= seed[(~i) & 3];
  const check = u32(0x18000001 | ((queryDigest[0] & 63) << 14) | ((proof[0] & 63) << 8));
  const packed = Buffer.concat([Buffer.from([0xca]), le32(frameNonce), le32(check), transformed, Buffer.from([(keyNonce >>> 16) & 255, (keyNonce >>> 24) & 255])]);
  const key = md5raw(signKey.subarray(0, 16));
  const iv = md5raw(signKey.subarray(16, 32));
  const encrypted = sdkCompactCipher(packed, key, iv, seconds, subs);
  const head = Buffer.alloc(20);
  le32(u32(seconds ^ 5)).copy(head, 0);
  for (let i = 0; i < 16; i++) head[4 + i] = frame[i] ^ ((seconds >>> ((i & 3) * 8)) & 255);
  return Buffer.concat([head, Buffer.from([keyNonce & 255, (keyNonce >>> 8) & 255, 0, 1]), encrypted]).toString('base64');
}
let sdkLadonChecksumCache = null;
function sdkLadonChecksum() {
  if (sdkLadonChecksumCache !== null) return sdkLadonChecksumCache;
  let crc = 0n;
  for (const byte of Buffer.from(SDK_LICENSE, 'ascii')) {
    crc ^= BigInt(byte);
    for (let i = 0; i < 8; i++) crc = (crc & 1n) ? ((crc >> 1n) ^ 0x95ac9329ac4bc9b5n) : (crc >> 1n);
  }
  sdkLadonChecksumCache = crc;
  return crc;
}
function sdkAdvanceLadon(previous, allocation, seconds) {
  const mixed = (allocation ^ sdkLadonChecksum() ^ BigInt(seconds)) & ((1n << 64n) - 1n);
  const rotated = rol64(mixed, 4);
  return (previous ^ Number(rotated & 0xffffffffn)) >>> 0;
}
function sdkDeviceProof(params) {
  const base = [
    [1, 2], [2, 4], [3, '8662'], [4, params.device_id],
    [5, 'Ai6svO3PyrwDOUSmO6ZcResxu'], [6, '!noperm!'], [7, 1777775], [8, 1777775],
    [9, 6], [10, 1777775], [11, '!notset!'], [12, 'Asia/Shanghai,8'], [13, 'zh_CN'], [14, 8],
    [16, { f: 255.24993896484375 }], [17, { f: 35.58599090576172 }], [18, { f: 3.467449188232422 }],
    [19, { f: 3.467449188232422 }], [20, { f: 255.1754913330078 }], [21, { f: 42.17544174194336 }],
    [22, '16'], [23, 82], [24, 72], [25, 3456776033270], [26, 3456776033270],
    [27, 3456776033270], [28, 3456776033274], [29, 1], [30, '25053RT47C'], [31, 'Redmi'],
    [32, '25053RT47C'], [33, '25053RT47C'], [34, 'Xiaomi'], [35, 'Redmi'], [36, 'Redmi'], [38, 62],
  ];
  const replacements = {
    3: params.aid, 4: params.device_id, 5: params.cdid, 22: params.os_version,
    30: params.device_type, 31: params.device_brand, 32: params.device_type, 33: params.device_type,
    34: params.device_brand, 35: params.device_brand, 36: params.device_brand,
  };
  return sdkMsg(base.map(([tag, v]) => [tag, tag in replacements ? replacements[tag] : v]));
}
function sdkSignV5(ctx, mats, img, queryStr, bodyBuf, milliseconds, token, previousLadon, bootstrap) {
  const params = ctx.params;
  const seconds = Math.floor(milliseconds / 1000);
  const queryDigest = sm3Sum(Buffer.from(queryStr, 'utf8'));
  const bodyDigest = bodyBuf && bodyBuf.length ? md5raw(bodyBuf) : Buffer.alloc(16);
  const proof = f13V5(queryDigest, bodyDigest, seconds);
  if (!proof) return null; // biến thể proof chưa tính được — người gọi dời vé
  const prefix = Buffer.alloc(8);
  prefix.writeBigUInt64LE(BigInt(bootstrap ? 2 : 0x0504));
  const counters = sdkMsg([[1, 2], [2, 1388734], [3, 1388734], [5, 1388734]]);
  const environment = sdkMsg([
    [1, 2], [6, 'v04.10.03.04-bugfix'], [7, (process.pid * 2) % 4294967296], [8, params.channel || ''],
    [12, sdkDeviceProof(params)], [14, params.version_name], [15, 4228], [19, BigInt(milliseconds) * 2n],
  ]);
  const state = JSON.stringify({ cmr: 16777216, cmr2: 16777216, vpn: 0, kd: 0, dyn: '', do: 0, tk: token != null });
  const nonce0 = randU32(); const keyNonce = randU32(); const frameNonce = randU32();
  const message = sdkMsg([
    [1, img.frame], [2, 10], [3, BigInt(nonce0) * 2n], [4, '8662'], [5, params.device_id],
    [6, SDK_LICENSE], [7, params.version_name], [8, SDK_VERSION_STR], [9, SDK_CODE_NUM * 2],
    [10, prefix], [12, seconds * 2], [13, proof], [14, queryDigest.subarray(0, 6)],
    [15, counters], [16, token || ''], [17, seconds * 2], [20, 'none'], [21, 738],
    [23, environment], [24, state],
  ]);
  const medusa = sdkEnvelopeV5(message, queryDigest, proof, seconds, keyNonce, frameNonce, mats.signKey, img.frame, prefix, img.subs);
  const allocation = readLE64(crypto.randomBytes(8), 0) & ~15n;
  const nextLadon = sdkAdvanceLadon(previousLadon, allocation, seconds);
  const headers = {
    'Content-Type': 'application/octet-stream', Accept: '*/*',
    'X-TT-Request-Tag': 't=0;n=0', 'X-SS-DP': '8662', 'X-Khronos': String(seconds),
    'X-Argus': le32(seconds).toString('base64'),
    'X-Ladon': be32(nextLadon).toString('base64'),
    'X-Gorgon': sdkGorgonFlags(queryStr, bodyBuf, seconds, prefix.subarray(0, 2)),
    'X-Helios': xHelios(seconds, randU32()),
    'X-Medusa': medusa,
    'X-SS-STUB': md5raw(bodyBuf).toString('hex').toUpperCase(),
    'X-VC-Bdturing-SDK-Version': '4.0.3.cn',
    'X-TT-Trace-ID': '00-' + crypto.randomBytes(16).toString('hex') + '-' + crypto.randomBytes(8).toString('hex') + '-01',
    'User-Agent': 'com.phoenix.read/74332 (Linux; U; Android ' + params.os_version + '; zh_CN; ' + params.device_type + '; Cronet/TTNetVersion:8d40f833_2026-03-03)',
  };
  const selected = { install_id: params.iid };
  for (const name of ['odin_tt', 'ttreq', 'store-region']) {
    const v = ctx.cookies && ctx.cookies[name];
    if (typeof v === 'string' && v) selected[name] = v;
  }
  selected['store-region-src'] = 'did';
  headers.Cookie = Object.keys(selected).map((k) => k + '=' + selected[k]).join('; ');
  return { headers, nextLadon };
}
function sdkDevicePayload(params, sentinel, token) {
  const stringIdx = [1, 19, 20, 23, 28, 31, 32, 38, 39, 50, 53, 93, 94, 95, 96, 109, 110, 111, 115, 135, 2000, 2001];
  const numberIdx = [13, 29, 30, 36, 37, 41, 42, 43, 49, 51, 52, 56, 57, 58, 59, 60, 61, 62, 63, 64, 66, 67, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 113, 114, 116, 117, 118];
  const values = new Map();
  for (const i of stringIdx) values.set(i, sentinel);
  for (const i of numberIdx) values.set(i, zigzagN(-999999));
  for (const [idx, key] of [[2, 'device_brand'], [3, 'device_type'], [6, 'os_version'], [7, 'resolution'], [9, 'rom_version']]) {
    values.set(idx, params[key] || sentinel);
  }
  values.set(5, 'Android');
  values.set(12, 'Asia/Shanghai,8');
  for (const [idx, key] of [[8, 'dpi'], [48, 'os_api']]) {
    const raw = String(params[key] == null ? '' : params[key]);
    values.set(idx, /^\d+$/.test(raw) ? zigzagN(parseInt(raw, 10)) : zigzagN(-999999));
  }
  const inner = sdkMsg([...values.entries()].sort((a, b) => a[0] - b[0]));
  const fields = [
    [1, inner], [3, 'android'], [4, SDK_VERSION_STR], [5, zigzagN(SDK_CODE_NUM)],
    [6, params.aid], [7, params.version_name], [8, params.device_id],
    [11, zigzagN(-999999)], [16, zigzagN(-999999)], [17, sentinel],
  ];
  if (token != null) fields.splice(1, 0, [2, token]);
  return sdkMsg(fields);
}
function sdkUpdatedParams(params) {
  return {
    ...params, version_name: '7.4.3.32', version_code: '74332',
    manifest_version_code: '74332', update_version_code: '74332',
    device_platform: 'android', os: 'android',
  };
}
function sdkPrepareBootstrap(ctx0, mats, img, ms0, token, previousLadon) {
  const params = sdkUpdatedParams(ctx0.params);
  const ctx = { params, cookies: ctx0.cookies };
  const plaintext = sdkDevicePayload(params, img.sentinel, token);
  for (let off = 0; off < 1024; off++) {
    const ms = ms0 + off;
    const fields = [
      ['lc_id', SDK_LICENSE], ['platform', 'android'], ['device_platform', 'android'],
      ['sdk_ver', SDK_VERSION_STR], ['sdk_ver_code', String(SDK_CODE_NUM)], ['app_ver', params.version_name],
      ['version_code', params.version_code], ['aid', params.aid], ['sdkid', params.sdkid || ''],
      ['subaid', params.subaid || ''], ['iid', params.iid], ['did', params.device_id],
      ['bd_did', params.bd_did || ''], ['client_type', 'inhouse'], ['region_type', 'ml'],
      ['mode', '2'], ['full_update_version_code', params.update_version_code],
    ];
    for (const key of ['os', 'ssmix', '_rticket', 'cdid', 'channel', 'app_name', 'version_name', 'manifest_version_code', 'update_version_code', 'resolution', 'dpi', 'device_type', 'device_brand', 'language', 'os_api', 'os_version', 'ac', 'host_abi', 'dragon_device_type', 'pv_player', 'compliance_status', 'need_personal_recommend', 'player_so_load', 'is_android_pad_screen', 'rom_version', 'device_id', 'klink_egdi']) {
      const value = key === '_rticket' ? String(ms) : (key === 'need_personal_recommend' ? '1' : (params[key] == null ? '' : String(params[key])));
      fields.push([key, value]);
    }
    const query = sdkUrlEncode(fields);
    const body = sdkExchangeRequest(plaintext, ms, mats.commonKey, img.innerKey);
    const signed = sdkSignV5(ctx, mats, img, query, body, ms, token, previousLadon, true);
    if (signed) return { url: SDK_GET_TOKEN_URL + '?' + query, headers: signed.headers, body, nextLadon: signed.nextLadon };
  }
  throw new Error('sdk-bootstrap: không rơi vào biến thể proof tính được');
}
function sdkPreparePlayback(ctx0, mats, img, ms0, token, previousLadon, episodeId) {
  const params = sdkUpdatedParams(ctx0.params);
  const ctx = { params, cookies: ctx0.cookies };
  const payload = {
    dr_scene: 'player', mixed_video_id_map: { '1004': [String(episodeId)] },
    biz_param: {
      detail_page_version: 0, device_level: 4, disable_digg_stat: false,
      need_all_video_definition: true, need_mp4_align: false, use_os_player: false,
      use_server_dns: false, video_platform: 1024,
    },
  };
  const body = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
  const names = ('device_platform os ssmix _rticket cdid channel aid app_name version_code version_name manifest_version_code update_version_code resolution dpi device_type device_brand language os_api os_version ac host_abi dragon_device_type pv_player compliance_status need_personal_recommend player_so_load is_android_pad_screen rom_version device_id iid klink_egdi').split(' ');
  for (let off = 0; off < 1024; off++) {
    const ms = ms0 + off;
    const pairs = [];
    for (const name of names) {
      const value = name === '_rticket' ? String(ms) : params[name];
      if (value) pairs.push([name, String(value)]);
    }
    const query = sdkUrlEncode(pairs);
    const signed = sdkSignV5(ctx, mats, img, query, body, ms, token, previousLadon, false);
    if (signed) {
      signed.headers['Content-Type'] = 'application/json; charset=utf-8';
      signed.headers['Content-Encoding'] = 'gzip';
      signed.headers.Accept = 'application/json';
      signed.headers['X-Reading-Request'] = ms + '-' + (100000000 + Math.floor(Math.random() * 900000000));
      signed.headers['X-TT-Store-Region'] = (ctx0.cookies && ctx0.cookies['store-region']) || 'cn';
      signed.headers['X-TT-Store-Region-Src'] = 'did';
      signed.headers['X-SS-REQ-TICKET'] = String(ms);
      return { url: SDK_PLAYBACK_URL + '?' + query, headers: signed.headers, body, nextLadon: signed.nextLadon, ua: signed.headers['User-Agent'] };
    }
  }
  throw new Error('sdk-playback: không rơi vào biến thể proof tính được');
}
async function sdkSend(prepared, limit) {
  const r = await httpRaw('POST', prepared.url, prepared.headers, prepared.body, 30000);
  if (r.status !== 200) throw new Error('sdk-send: HTTP ' + r.status);
  if (!r.body.length || r.body.length > limit) throw new Error('sdk-send: đáp rỗng/quá cỡ');
  return r.body;
}
let sdkState = null;
async function sdkSession(cacheDir) {
  if (sdkState && sdkState.cacheDir === cacheDir) return sdkState;
  const matsAll = await sdkMaterials(cacheDir);
  const ctx = await sdkRegister(cacheDir);
  sdkState = { cacheDir, ctx, keys: matsAll.keys, img: matsAll.img, token: null, ladon: 0, fresh: false };
  return sdkState;
}
async function sdkBootstrap(state) {
  const mats = { signKey: state.keys.signKey, commonKey: state.keys.commonKey };
  let prepared = sdkPrepareBootstrap(state.ctx, mats, state.img, Date.now(), null, state.ladon);
  let result = sdkExchangeResponse(await sdkSend(prepared, 131072), state.keys.commonKey, state.img.innerKey);
  state.ladon = prepared.nextLadon;
  if (result.status === 202) {
    prepared = sdkPrepareBootstrap(state.ctx, mats, state.img, Date.now(), result.token, state.ladon);
    result = sdkExchangeResponse(await sdkSend(prepared, 131072), state.keys.commonKey, state.img.innerKey);
    state.ladon = prepared.nextLadon;
  }
  if (result.status !== 200) throw new Error('sdk-bootstrap: trạng thái ' + result.status);
  state.token = result.token;
  state.fresh = true;
  logFn({ kind: 'hg-sdk-bootstrap' });
}
async function sdkPlaybackOnce(state, episodeId) {
  const mats = { signKey: state.keys.signKey, commonKey: state.keys.commonKey };
  const prepared = sdkPreparePlayback(state.ctx, mats, state.img, Date.now(), state.token, state.ladon, episodeId);
  state.ladon = prepared.nextLadon;
  const raw = await sdkSend(prepared, 2 * 1024 * 1024);
  const env = JSON.parse(raw.toString('utf8'));
  if (!env || String(env.code) !== '0') throw new Error('sdk-playback: mã lỗi ' + (env && env.code));
  const data = env.data || {};
  const entries = data['1004'] || data;
  const entry = entries && entries[String(episodeId)];
  const model = entry && entry.video_model;
  if (model == null) throw new Error('sdk-playback: không có mô hình phát');
  const pb = parsePlaybackModel({ data: { video_model: model } }, String(episodeId));
  pb.ua = prepared.ua;
  return pb;
}
async function fetchViaSdkJs(episodeId) {
  const cacheDir = path.join(dataBaseDir || os.tmpdir(), 'hongguo-sdk-cache');
  const state = await sdkSession(cacheDir);
  if (!state.token) await sdkBootstrap(state);
  const reused = !state.fresh;
  try {
    const pb = await sdkPlaybackOnce(state, episodeId);
    state.fresh = false;
    logFn({ kind: 'hg-api-sdk-js', ep: String(episodeId) });
    return pb;
  } catch (e) {
    if (!reused) throw e;
    state.token = null; state.ladon = 0;
    await sdkBootstrap(state);
    const pb = await sdkPlaybackOnce(state, episodeId);
    state.fresh = false;
    logFn({ kind: 'hg-api-sdk-js', ep: String(episodeId) });
    return pb;
  }
}
const sleepMs = (ms) => new Promise((res) => setTimeout(res, ms));
let lastStreamAt = 0;
let lastGoodRoute = '';
function playbackRoutes(p, episodeId) {
  const routes = [
    ['preload', () => fetchPreload(p, episodeId)],
    ['video_tab', () => fetchVideoTab(p, episodeId)],
    ['player_b', () => fetchPlaybackV5On(HOST_B, p, episodeId, 377)],
    ['player_a', () => fetchPlaybackV5On(HOST_A, p, episodeId, 377)],
    ['model_a', () => fetchVideoModelV5(HOST_A, p, episodeId)],
    ['model_c', () => fetchVideoModelV5(HOST_C, p, episodeId)],
    ['legacy', () => fetchPlaybackApi(p, episodeId)],
  ];
  if (lastGoodRoute) {
    const i = routes.findIndex((r) => r[0] === lastGoodRoute);
    if (i > 0) { const [r] = routes.splice(i, 1); routes.unshift(r); }
  }
  return routes;
}
// Điểm của 1 mô hình phát để so các kênh với nhau: chiều cao của luồng mà
// pickStream sẽ chọn, cộng điểm nền lớn khi mô hình có ít nhất 1 luồng KHÔNG
// phải bytevc2 (bytevc2 là codec riêng của ByteDance, ffmpeg không giải mã
// được — mô hình chỉ có bytevc2 dù 1080 vẫn thua mô hình có 720 giải mã được).
function routeScoreOf(pb) {
  const streams = (pb && pb.streams) || [];
  if (!streams.length) return 0;
  const st = pickStream(streams);
  const h = (st && st.height) || 0;
  const decodable = streams.some((s) => !/bytevc2/i.test(s.codec || ''));
  return (decodable ? 100000 : 0) + h;
}
// Trần phân giải đã biết theo từng bộ: khi 1 bộ từng quét đủ mọi kênh mà trần
// vẫn dưới 1080, các tập sau của CHÍNH bộ đó gặp kênh trả đúng trần là chốt
// luôn — khỏi đốt quota khách quét lại vô ích. Bộ khác không dùng chung trần.
const cappedBestBySeries = new Map();
// Quét route theo kỷ luật: route rỗng -> chờ 250ms thử lại đúng route đó 1 lần rồi
// mới sang route kế; lỗi cứng (HTTP 403/429, mã nghiệp vụ) thì DỪNG ngay, không nã
// tiếp. Route đầu tiên trả được mà mô hình chưa tới 1080 thì KHÔNG chốt ngay:
// quét tiếp các route còn lại và giữ mô hình có phân giải cao nhất; route nào đủ
// 1080 thì chốt luôn. Mọi route đều rỗng mới ném lỗi rỗng tổng hợp.
async function scanPlaybackRoutes(p, episodeId, seriesId) {
  let lastErr = null;
  let best = null;
  let bestRoute = '';
  const knownCap = seriesId ? (cappedBestBySeries.get(String(seriesId)) || 0) : 0;
  for (const [name, fn] of playbackRoutes(p, episodeId)) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const pb = await fn();
        const sc = routeScoreOf(pb);
        if (!best || sc > routeScoreOf(best)) { best = pb; bestRoute = name; }
        if (sc >= 100000 + 1080) { lastGoodRoute = name; return { pb, route: name }; }
        if (knownCap && sc >= knownCap) { lastGoodRoute = name; return { pb, route: name }; }
        break; // route này đã trả được (dù chưa cao) -> sang route kế tìm mức cao hơn
      } catch (e) {
        lastErr = e;
        if (!e.emptyBody) throw e;
        logFn({ kind: 'hg-api-route-empty', route: name, attempt });
        if (attempt === 0) await sleepMs(250);
      }
    }
  }
  if (best) {
    lastGoodRoute = bestRoute;
    if (seriesId) {
      if (cappedBestBySeries.size > 50) cappedBestBySeries.clear();
      cappedBestBySeries.set(String(seriesId), routeScoreOf(best));
    }
    return { pb: best, route: bestRoute };
  }
  const err = new Error('Mọi kênh phát đều trả rỗng cho thiết bị khách');
  err.emptyBody = true;
  err.cause = lastErr;
  throw err;
}
// Lấy luồng tải của 1 tập: { url, audioUrl, decKey, duration, definition, codec, protected, height, capped }.
// capped = true khi mọi kênh đều không có mức 1080 cho tập này — renderer dùng để
// báo rõ cho người dùng là đang tải bản thấp hơn vì nguồn chỉ có tới đó.
// decKey có giá trị khi luồng bị mã hoá CENC — main dùng nó để giải mã ngay trong lúc tải.
async function getEpisodeStream(seriesId, epN) {
  const detail = await getSeriesEpisodes(seriesId);
  const ep = detail.episodes.find((e) => e.n === epN);
  if (!ep) throw new Error('Không thấy tập ' + epN + ' trong dữ liệu app của bộ này');
  // Nhịp lấy nguồn: cách nhau tối thiểu 1 giây như hàng đợi phát của app thật.
  const wait = 1000 - (Date.now() - lastStreamAt);
  if (wait > 0) await sleepMs(wait);
  lastStreamAt = Date.now();
  let p = await ensureDevice();
  let got = null;
  try { got = await scanPlaybackRoutes(p, ep.id, seriesId); }
  catch (e) {
    if (!e.emptyBody) throw e;
    // 7 route API rỗng -> kênh SDK (lõi vân tay thật + SDI token), đường cứu đã thực
    // chứng của hongguo-drama trong các đợt rỗng diện rộng.
    try { got = { pb: await fetchViaSdk(ep.id), route: 'sdk' }; }
    catch (sdkErr) {
      logFn({ kind: 'hg-api-sdk-fail', msg: sdkErr.message });
      // SDK cũng không qua: chỉ đổi danh tính TỐI ĐA 1 lần, và chỉ khi đã cách lần
      // đổi trước >= 30 giây — thay cho cơ chế cũ đốt 6 đăng ký cho 1 tập.
      if (Date.now() - lastRotateAt < 30000) throw new Error('Cả 7 kênh phát đều không trả dữ liệu cho thiết bị khách; kênh SDK: ' + sdkErr.message);
      logFn({ kind: 'hg-api-rotate-once' });
      p = await rotateDeviceOnce();
      got = await scanPlaybackRoutes(p, ep.id, seriesId).catch((e2) => { throw new Error('Cả 7 kênh phát đều không trả dữ liệu, kể cả sau khi đổi danh tính khách 1 lần (' + e2.message + '); kênh SDK: ' + sdkErr.message); });
    }
  }
  // Kênh SDK là "cửa" cuối: các route API đã trả được nhưng mô hình tốt nhất vẫn
  // dưới 1080 thì hỏi thêm kênh SDK — nó trả mô hình cao hơn thì lấy, lỗi thì giữ
  // nguyên kết quả API (không vì tìm mức cao hơn mà làm hỏng lượt tải).
  if (got.route !== 'sdk' && routeScoreOf(got.pb) < 100000 + 1080) {
    try {
      const sdkPb = await fetchViaSdk(ep.id);
      if (sdkPb && routeScoreOf(sdkPb) > routeScoreOf(got.pb)) got = { pb: sdkPb, route: 'sdk' };
    } catch (e) { logFn({ kind: 'hg-api-sdk-upgrade-fail', msg: e.message }); }
  }
  const pb = got.pb; const route = got.route;
  logFn({ kind: 'hg-api-playback', route, series: String(seriesId), ep: epN });
  const st = pickStream(pb.streams);
  let decKey = '';
  if (pb.keyMaterial) {
    try { decKey = deriveKey(pb.keyMaterial); } catch (e) { logFn({ kind: 'hg-api-key-fail', msg: e.message }); }
  }
  if (st.protected && !decKey) throw new Error('Tập này bị mã hoá mà app không suy được khoá giải mã');
  logFn({ kind: 'hg-api-stream', series: String(seriesId), ep: epN, def: st.definition, codec: st.codec, prot: !!st.protected, key: decKey ? 'yes' : 'no' });
  return { url: st.url, audioUrl: pb.audioUrl || '', decKey, ua: pb.ua || '', duration: pb.duration || ep.duration || 0, definition: st.definition, codec: st.codec, protected: !!st.protected, height: st.height || 0, capped: !!(st.height && st.height < 1080) };
}

module.exports = { init, getSeriesEpisodes, getEpisodeStream, deriveKey, newMedusaV5Input, assembleMedusaV5, fetchViaSdkJs, _sdk: { sdkCrc16, sdkXteaChain, sdkSdiEncrypt, sdkSdiDecrypt, sdkLoadAssets, sdkDecodeConfig, sdkReadImage, sdkMaterials, sdkRegister, sdkSession, sdkBootstrap, sdkCompactCipher, sdkEnvelopeV5, sdkGorgonFlags, ttDecrypt, keyHash, xmxor, f13Variant, f13Tail } };

// ================= X-MEDUSA V5 (port từ đặc tả công khai) =================
const PLAYBACK_V5_SBOX = Buffer.from('UykP6eUfMW+Q90p+A002d4SrSSN80BNc3GMsMi/Tvg4mJKQX7NkVGn/2T2BzCof5RF7GraL4ZdIraWxBiPJMDfN7dVELk59rwv5og+aLyMciGBugvbCMmHG1DJoWtG7qju0gukuKFOD88UaNu+8FqT5anX3PBomGNcH9mfXeKHqAxZTaqrGbYnn711Bwy1LrJVXEVuOeeDmFOHTi8AE6wLZHQtjKEOS3nJVd6LhDzk7UZKanLtUICRyS57Pu3R4d0Sr6wyFhj6PWX5FnyYL0PWalPGoZl1hbNG2/lnL/N828BzstrhFFMwTfAIFUdrKhP8zbMLlXqKyv4SdAAkhZEjiSJWPjZAbTeiQQC3kCoCgETiGEU8KjmRmcnRPcQMVbpn5QInOFDr3BouIYi48tnjy5CbjEaiqfSm3ZMAfq+mW3s6iBqpCMx08K12u7tYYXw3ASygWkaf1E5i7s8eQnLOhgwK5erfmbINjwI0F0AG8/EQ12V9AWRdTv+PcUccv+HLL1Jkhye/PJ3lUVPgMbTWF1fbY9v3eC7q/pAYqIkTYvsUdZrDK6sDs0mutaN3xRVr5MjfvhOmhL2jnPg2aXyJRUX+DySRrOqfxiUvT/Hg/nK9Lfbmen9jXlvMbRpd2VHYmWCIehjrQMeFzbH4DtQimTM6uYzdZ/MWzVQ0ZYXczXWftyJ4mwiAfMD9opP35eGBm7A1NRcCCzHT0AN0lSvqLEIehiBAqeyJKgWyZreg0Mwxb0g7ga85cVZX/+Mq2N4MEwd2RgNSNu5TY+X5AOmnz4UKgc2ZYLbfczFyJvmeqm//Fc7DSsuYJGY5uRirKFFGanzfxK0bUsKulaWNNzTkfd1bdWAZP2RO+cQIt97jm01qq/Tedh4yUtTHujhDGHdF1V5qXbBdQrRcrtQ8DF0LZL+p2UpKnY8vDhoQjc/SiP0rwfx71nVBITgWnLCSSYdbo7aM+xEYCvrhBPyXiVccbfzgJBOIZ5auIePEiMwhufQjoGbC6r+Y4v3utXduT10JpRW6WMu6s+N7Cf1PbZJE34BRLoTNeVa+MBz2TxQp1YV3zCQfOixlUUT4Gq+VpOEI2olLOJcFYa6QAmGfu6yR+pIu0gK/xiywjg3ip/NjFDX4tHyKPFY7TbQHHOdMRtpvppap4oLR6CXWY7k7/VbEjc4YhLsQ/M6gY5KfdGRD/YMKQjLlPaIaHy0b3+vDoCwQobitMdBP1hZZDScqxzfpjrM69gUocWvueOwO6GmQMRdyd9nP8yVCxnyvX0RZFoEzWuDhePNAmngD24OJLd5bm38MdQ4krvB3ut1nigm4ULhOwVl+SWPLXmdd8cDW+2GEluzXbDXHmDJVkML7J6Xg==', 'base64');
const PB_MAGIC = Buffer.from('2d4b4fca49750d433fb5ae2c226dcc56', 'hex');
const PB_SIGNKEY = Buffer.from('b23c2a470a20d105dc3f8c4438f8272ed46d6c89ffdcdedd5108698d26e9489d', 'hex');
const PB_LICENSE = '646637794';
const md5Buf = (b) => crypto.createHash('md5').update(b).digest();
function xorBytes(a, b) { const out = Buffer.alloc(a.length); for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i % b.length]; return out; }
const ror32b = (x, n) => { n &= 31; return n === 0 ? u32(x) : u32((x >>> n) | (x << (32 - n))); };

// --- AES biến thể (aesV3) ---
function expandAESWith(key, init, box) {
  const initial = Buffer.alloc(16);
  for (let i = 0; i < 4; i++) initial.writeUInt32LE(init, i * 4);
  const expanded = Buffer.alloc(48);
  xorBytes(initial, key).copy(expanded, 0);
  let rounds = 8;
  for (let i = 4; i < 12; i++) {
    const at = 4 * (i - 1);
    let a = expanded[at], b = expanded[at + 1], c = expanded[at + 2], d = expanded[at + 3];
    if ((i & 3) === 0) {
      const t = (((init >>> (rounds & 24)) ^ box[b]) & 255);
      b = box[c]; c = box[d]; d = box[a]; a = t;
    }
    rounds += 2;
    expanded[at + 4] = a ^ expanded[at - 12];
    expanded[at + 5] = b ^ expanded[at - 11];
    expanded[at + 6] = c ^ expanded[at - 10];
    expanded[at + 7] = d ^ expanded[at - 9];
  }
  return expanded; // 12 hàng khoá x 4 byte
}
function aesV3Block(box, con2, order, keys, value) {
  const state = [0, 1, 2, 3].map((i) => [value[i * 4], value[i * 4 + 1], value[i * 4 + 2], value[i * 4 + 3]]);
  const addCon = (off) => { for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) state[i][j] ^= keys[off + i * 4 + con2[j]]; };
  addCon(0);
  for (let r = 1; r < 3; r++) {
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) state[i][j] = box[state[i][j]];
    const oldRows = state.map((row) => row.slice());
    for (let i = 0; i < 4; i++) state[i] = oldRows[con2[i]];
    const flat = []; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) flat.push(state[i][j]);
    for (let i = 0; i < 16; i++) state[i >> 2][i & 3] = flat[order[i]];
    if (r === 1) {
      const old = state.map((row) => row.slice());
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) state[i][j] = old[i][con2[j]];
      const xt = (x) => { let v = (x << 1) & 255; if (x & 128) v ^= 0x1b; return v; };
      for (let i = 0; i < 4; i++) {
        const t = state[0][i] ^ state[1][i] ^ state[2][i] ^ state[3][i];
        const u = state[0][i];
        state[0][i] ^= t ^ xt(state[0][i] ^ state[1][i]);
        state[1][i] ^= t ^ xt(state[1][i] ^ state[2][i]);
        state[2][i] ^= t ^ xt(state[2][i] ^ state[3][i]);
        state[3][i] ^= t ^ xt(state[3][i] ^ u);
      }
    }
    addCon(r * 16);
  }
  const out = Buffer.alloc(16);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) out[i * 4 + j] = state[i][j] ^ keys[16 + i * 4 + j];
  return out;
}
function encryptPlaybackV5(data, key, iv, ts) {
  const word = ts & 3;
  const box = PLAYBACK_V5_SBOX.subarray(word * 256, (word + 1) * 256);
  const initial = [0xbbb5de72, 0xd4638d5b, 0x92a5f73b, 0x89f8a1c9][word];
  const con2 = [[2, 0, 3, 1], [1, 3, 2, 0], [3, 2, 1, 0], [2, 3, 1, 0]][word];
  const order = [
    [0, 9, 14, 15, 4, 13, 2, 7, 8, 1, 6, 3, 12, 5, 10, 11],
    [0, 9, 14, 11, 4, 13, 2, 3, 8, 1, 6, 15, 12, 5, 10, 7],
    [0, 9, 14, 3, 4, 13, 2, 15, 8, 1, 6, 11, 12, 5, 10, 7],
    [0, 9, 14, 15, 4, 13, 2, 3, 8, 1, 6, 11, 12, 5, 10, 7],
  ][word];
  const keys = expandAESWith(key, initial, box);
  const wire = [6, 5, 3, 4, 2, 7, 1, 0];
  const compact = [1, 7, 3, 6, 2, 0, 4, 5];
  const plain = Buffer.alloc(32);
  for (let i = 0; i < 31; i++) for (let j = 0; j < 8; j++) {
    const at = i * 8 + j;
    if (at < data.length) plain[i] |= ((data[at] >> wire[j]) & 1) << compact[j];
  }
  plain[31] = 1;
  const first = aesV3Block(box, con2, order, keys, xorBytes(plain.subarray(0, 16), iv));
  const bits = Buffer.concat([first, aesV3Block(box, con2, order, keys, xorBytes(plain.subarray(16, 32), first))]);
  const out = Buffer.from(data);
  for (let i = 0; i < 31; i++) for (let j = 0; j < 8; j++) {
    const at = i * 8 + j;
    if (at < out.length) out[at] = (out[at] & ~(1 << wire[j])) | (((bits[i] >> compact[j]) & 1) << wire[j]);
  }
  return Buffer.concat([Buffer.from([bits[31]]), out]);
}

// --- xmxor + keyHash ---
function xmxor(data, key) {
  const n = data.length;
  const enc = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    const at = (i * 4) & 28;
    const d0 = key[at], d1 = key[at + 1];
    let d2 = ((data[i] << 4) | (data[i] >> 4)) & 255;
    d2 = (d2 + d0) & 255;
    d2 = (~d2 ^ d1) & 255;
    d2 = ((d2 << 3) | (d2 >> 5)) & 255;
    d2 = (d2 + d1) & 255;
    d2 = (d2 ^ d0) & 255;
    enc[n - i - 1] = (~d2) & 255;
  }
  const last = enc[n - 1] ^ enc[n - 2];
  const first = enc[0];
  enc[0] = ((~last) + first) & 255;
  enc[1] = ((enc[0] ^ enc[n - 1] ^ 254) + enc[1]) & 255;
  const shifted = ((enc[1] << 3) | (enc[1] >> 5)) & 255;
  const fix2 = ((last - first) ^ (shifted ^ 2)) & 255;
  enc[2] = (enc[2] + fix2) & 255;
  for (let i = 0; i < n - 4; i++) {
    const sh = ((enc[i + 2] << 3) | (enc[i + 2] >> 5)) & 255;
    const temp = (sh ^ enc[i + 1] ^ ((i + 3) & 255)) & 255;
    enc[i + 3] = (((~temp) & 255) + enc[i + 3]) & 255;
  }
  enc[n - 1] ^= enc[n - 2];
  let sum = 0;
  for (let i = 1; i < n; i++) sum += enc[i];
  enc[0] = ((enc[0] ^ enc[1]) + (sum & 255)) & 255;
  return enc;
}
function keyHash(signKey, random) {
  const buf = Buffer.concat([signKey, le32(random), signKey]);
  const hash = sm3Sum(buf);
  const d1 = (random >>> 16) & 255;
  let d2 = u32(((d1 << 11) | (random >>> 24)));
  d2 = u32(d2 ^ (d1 >>> 5)); // Go: d1 là byte, phép >> trên uint32(d1)
  d2 = u32(d2 ^ d1);
  d2 = u32(~d2);
  return { hash, seed: le32(d2) };
}

// --- f13 V5 (biến thể 5: MD5 biến thể; 12: SHA biến thể) ---
const F13_IV = [0x79e0f2fb, 0xc8b52570, 0xebc2f8cd, 0x7c104d93];
const F13_FINAL = [0x19be4866, 0xe85986b4, 0xe19b326e, 0x71d1d7d4];
const F13_PAD = [0x84, 0x96, 0x77, 0x9d, 0xd4, 0x15, 0x0b, 0xf8];
const F13_K = [
  0xa7aefe20, 0x7149f1d6, 0x47e4ca07, 0xe9b58f67, 0x93b924de, 0xc614d0f5, 0x38afe0ef, 0xb2bbad73,
  0xe24444c3, 0x9d3aec9b, 0xdf7b37e4, 0xd8b16d40, 0xf8ac31b8, 0x76b9a90b, 0x31d833ee, 0x953fce64,
  0x6a6b2b48, 0x8c138276, 0x6d24a010, 0x18da124b, 0xbbeb82ee, 0x39f7ea56, 0x149f4fe1, 0x229946bc,
  0x0327f309, 0xf4f50e66, 0x62d569aa, 0x78419f92, 0x4db088a7, 0x7430a018, 0xf31d88f4, 0x2f4ed651,
  0x9b13fe59, 0x45c5910d, 0x374bf0ec, 0xd5a5b69e, 0xefaceb16, 0x714f4811, 0x4c98233b, 0xc9e6e7b1,
  0xd0623b3f, 0xdf5e4f6f, 0xccb31244, 0xaddab856, 0x6faf9c9e, 0x62804e10, 0x6fa7e29d, 0x7e429d51,
  0xcdb31e01, 0xb339e419, 0xe497a8a3, 0xebeca6bc, 0x1746cd57, 0xfbf4f54a, 0xd5ea2a8b, 0xb4f02ed2,
  0x0512b192, 0xefad4d29, 0xd59bec05, 0x2a1436e2, 0xfaea73c1, 0x1ebdbae8, 0x8ff257bd, 0x2d59351d,
];
const F13_ORDER = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  0, 10, 5, 14, 3, 4, 15, 13, 6, 1, 12, 8, 9, 7, 11, 2,
  8, 10, 3, 1, 14, 3, 7, 2, 5, 0, 13, 9, 11, 4, 15, 12,
  8, 9, 15, 10, 2, 6, 5, 13, 13, 1, 7, 3, 11, 14, 4, 12,
];
const F13_SHIFT = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const BR0_TT = [
  0xebb64faf, 0x07aadcc2, 0xcf3187bf, 0xe01138ff, 0x6d0bfcff, 0x5a30a3be, 0xb41ad638, 0x34180eb8,
  0xf233eb6f, 0xb1a584cc, 0xccc30dc7, 0x47d1db51, 0xd55653de, 0x70a84fa1, 0x57473c12, 0xf76f0288,
  0x2c077f0a, 0xda0dcad0, 0xfbb86f6c, 0xfdc4cf00, 0x688a020d, 0xe676c6a6, 0x8cd6338b, 0x1a3c8d0e,
  0xcce8b06b, 0x6ad0ed0b, 0xa0522717, 0xdc71ac83, 0x2285db71, 0xd5b4dda6, 0x736f8650, 0x6560306c,
  0x617ce2a6, 0xe423417e, 0x0a40e143, 0x544e4032, 0x88dffb2a, 0x716c1ae0, 0x4c467a88, 0x05b23bb3,
  0xe1d0b866, 0xbaa3dcb8, 0xae3374d3, 0xc3381a50, 0x1702f75b, 0xfe6da368, 0xf0b4cf48, 0x4e0ffbb8,
  0x72aad10d, 0x26c53a3d, 0xf2bce0f6, 0xb4557581, 0x4a257fdd, 0x8c3182a2, 0xab0b3b86, 0x3d5dfb14,
  0x4f103634, 0xd37b52d7, 0x444eff16, 0xeb0a33d1, 0x6ca86f6e, 0x00284ba7, 0x08387cfa, 0x5fb37586,
];
const BR0_INIT = [0x7aba4fc8, 0x67166507, 0x6403fa00, 0x340f512f, 984304912, 3005047866, 2874125293, 2152413264];
const rol32b = (x, n) => { n &= 31; return n === 0 ? u32(x) : u32((x << n) | (x >>> (32 - n))); };
const ror8 = (v, n) => { n &= 7; return n === 0 ? v : ((v >> n) | (v << (8 - n))) & 255; };
function getIV(iv, data) {
  let value = u32(iv);
  for (let i = 0; i < data.length; i++) {
    const b = data[i];
    if ((i & 1) === 0) value = u32((value >>> 4) ^ value ^ u32(value << 6) ^ b);
    else { const inner = u32((value >>> 7) ^ value ^ u32(b | u32(value << 12))); value = u32(~inner); }
  }
  return value;
}
function f13Variant(querySM3, bodyMD5, ts) {
  return getIV(getIV(getIV(0x20230928, querySM3), bodyMD5), le32(ts)) & 15;
}
function f13Tail(head) {
  let h = 0x20220420;
  for (let i = 0; i < 8; i++) {
    const cb = head[i];
    if ((i & 1) === 0) h = u32(u32((h << 7) ^ cb ^ (h >>> 3)) ^ h);
    else h = u32(~u32(u32((h << 11) | cb) ^ (h >>> 5) ^ h));
  }
  const out = le32(h);
  out[0] &= 0xdb;
  out[3] ^= 1;
  return out;
}
function f13HeadMD5(querySM3, bodyMD5, ts) {
  const inp = Buffer.alloc(52);
  querySM3.copy(inp, 0); bodyMD5.copy(inp, 32); inp.writeUInt32LE(ts, 48);
  const w = (at) => inp.readUInt32LE(at);
  const pad = F13_PAD.map((b) => ror8(b, ((ts - 1) >>> 0) & 7));
  const padW = (o) => (pad[o] | (pad[o + 1] << 8) | (pad[o + 2] << 16) | (pad[o + 3] << 24)) >>> 0;
  const m = [w(36), w(32), padW(0), w(24), w(40), w(28), padW(4), w(44), w(0), w(4), w(8), 0x1a0, w(48), w(16), w(20), w(12)];
  const iv = F13_IV.map((v) => ror32b(v, (ts + 2) & 31));
  let a = iv[0], b = iv[1], c = iv[2], d = iv[3];
  for (let i = 0; i < 64; i++) {
    let f;
    const q = (i / 16) | 0;
    if (q === 0) f = d ^ (b & (c ^ d));
    else if (q === 1) f = c ^ (d & (b ^ c));
    else if (q === 2) f = b ^ c ^ d;
    else f = c ^ (b | ~d);
    const k = ror32b(F13_K[i], (ts + 3 + q) & 31);
    const x = u32(a + f + m[F13_ORDER[i]] + k);
    const nb = u32(b + rol32b(x, F13_SHIFT[i]));
    a = d; d = c; c = b; b = nb;
  }
  const state = [a, b, c, d];
  const out = Buffer.alloc(16);
  for (let i = 0; i < 4; i++) out.writeUInt32LE(u32((iv[i] + state[i]) ^ ror32b(F13_FINAL[i], (ts + 8) & 31)), i * 4);
  return out;
}
function expandWords(data) {
  const di = [];
  for (let off = 0; off + 4 <= data.length; off += 4) di.push(data.readUInt32BE(off));
  let di0 = di[0];
  for (let i = 0; i < 112; i++) {
    const di1 = di[i + 1], di14 = di[i + 14];
    const r1 = rol32b(di1, 14) ^ rol32b(di1, 25) ^ (di1 >>> 3);
    const r2 = rol32b(di14, 13) ^ rol32b(di14, 15) ^ (di14 >>> 10);
    di.push(u32(di0 + di[i + 9] + r1 + r2));
    di0 = di1;
  }
  return di;
}
function mixRounds(stateIn, rounds, di, tt, ivV1) {
  let state = stateIn.slice();
  for (let i = 0; i < rounds[0]; i++) {
    const base = u32(ivV1 + i);
    const w = di[base & 127];
    const ix = (k) => rounds[k];
    const n1 = ((state[ix(3)] ^ state[ix(4)]) & state[ix(1)]) ^ state[ix(3)];
    const n2 = rol32b(state[ix(1)], 26) ^ rol32b(state[ix(1)], 21) ^ rol32b(state[ix(1)], 7);
    const n4 = u32(w + n1 + n2 + tt[base & 63] + state[ix(5)]);
    const n5 = rol32b(state[ix(2)], 30) ^ rol32b(state[ix(2)], 19) ^ rol32b(state[ix(2)], 10);
    const n6 = (state[ix(2)] & state[ix(6)]) | ((state[ix(2)] | state[ix(6)]) & state[ix(7)]);
    const n7 = u32(n5 + n6);
    const old = state[ix(9)];
    const last = state[state.length - 1];
    state = [last, ...state.slice(0, state.length - 1)];
    state[ix(10)] = u32(n7 + n4);
    state[ix(8)] = u32(old + n4);
  }
  return state;
}
function f13HeadSHA(querySM3, bodyMD5, ts) {
  const seed = 0x9d4a97c2;
  const count = u32(seed + ts);
  const table = BR0_TT.map((v) => ror32b(v, (count + 1) & 31));
  const pad = [0xfa, 0x45, 0x61, 0xd7].map((v) => (((v | (v << 8)) & 0xffff) >>> ((count + 2) & 7)) & 255);
  const data = Buffer.concat([querySM3, bodyMD5, le32(ts), Buffer.from(pad), Buffer.from([0, 0, 0, 0, 0, 0, 1, 0xa0])]);
  const words = expandWords(data);
  const initial = BR0_INIT.map((v) => ror32b(v, count & 31));
  const state = mixRounds(initial, [96, 1, 3, 4, 0, 6, 5, 2, 0, 7, 7], words, table, seed);
  const result = Buffer.alloc(32);
  for (let i = 0; i < 8; i++) result.writeUInt32BE(u32(state[i] + initial[i]), i * 4);
  const out = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) out[i] = result[i] ^ result[i + 16];
  return out;
}
function f13V5(querySM3, bodyMD5, ts) {
  const variant = f13Variant(querySM3, bodyMD5, ts);
  let head;
  if (variant === 5) head = f13HeadMD5(querySM3, bodyMD5, ts);
  else if (variant === 12) head = f13HeadSHA(querySM3, bodyMD5, ts);
  else return null;
  return Buffer.concat([head, f13Tail(head)]);
}
function newMedusaV5Input(query, body, ts) {
  const querySM3 = sm3Sum(Buffer.from(query, 'utf8'));
  const bodyMD5 = body != null ? md5Buf(body) : Buffer.alloc(16);
  const digest = f13V5(querySM3, bodyMD5, ts);
  if (!digest) return null;
  return { querySM3, bodyMD5, digest, ts };
}

// --- lắp thông điệp medusa + niêm phong ---
const NOT_SET = '!notset!';
const NO_PERM = '!noperm!';
const zigzagB = (v) => { const b = BigInt(v); return (b << 1n) ^ (b >> 63n); };
const protoSIntF = (tag, v) => Buffer.concat([protoKey(tag, 0), varint(zigzagB(v))]);
const protoEmptyF = (tag) => Buffer.concat([protoKey(tag, 2), Buffer.from([0])]);
function protoFloatF(tag, f) {
  const b = Buffer.alloc(4); b.writeFloatLE(f, 0);
  return Buffer.concat([protoKey(tag, 5), b]);
}
let medusaCounter = null;
function nextMedusaCount() {
  if (medusaCounter === null) medusaCounter = 20 + (Date.now() % 100);
  return ++medusaCounter;
}
function medusaDeviceOf(query, deviceID) {
  const model = queryValue(query, 'device_type');
  if (!model) return null;
  const h = crypto.createHash('sha256').update(Buffer.concat([Buffer.from('medusa-device\0', 'utf8'), Buffer.from(deviceID, 'utf8')])).digest();
  const pick = (i, n) => h.readUInt32LE(i * 4) % n;
  const f32 = Math.fround;
  const storage = f32(f32([106.83, 108.57, 229.36, 233.91, 487.62][pick(0, 5)]) + f32(f32(pick(1, 400)) / 1000));
  const memory = f32(f32([5.37, 7.42, 11.18, 15.07][pick(2, 4)]) + f32(f32(pick(3, 90)) / 1000));
  const day = 24 * 60 * 60 * 1000;
  return {
    AppVersion: queryValue(query, 'version_name'),
    Model: model,
    Brand: queryValue(query, 'device_brand'),
    OSVersion: queryValue(query, 'os_version'),
    InstallMillis: 1795440816000 - day - pick(4, 20 * day),
    StorageGB: storage,
    StorageFreeGB: f32(storage * f32(0.25 + f32(f32(pick(5, 500)) / 1000))),
    MemoryGB: memory,
    MemoryFreeGB: f32(0.35 + f32(f32(pick(6, 900)) / 1000)),
  };
}
function medusaV5DeviceBlock(deviceID, env, nowMillis) {
  const d = env.Device;
  const str = (tag, s) => pbString(tag, s === '' ? NOT_SET : s);
  return Buffer.concat([
    protoSIntF(1, 1), pbString(3, '8662'), pbString(4, deviceID),
    pbString(5, NOT_SET), pbString(6, NO_PERM),
    protoSIntF(7, -888888), protoSIntF(8, -888888), protoSIntF(9, 2), protoSIntF(10, -888888),
    pbString(11, NOT_SET), pbString(12, 'Asia/Shanghai,8'), pbString(13, 'zh_CN'),
    protoSIntF(14, 8),
    protoFloatF(16, d.StorageGB), protoFloatF(17, d.StorageFreeGB), protoFloatF(18, d.MemoryGB), protoFloatF(19, d.MemoryFreeGB),
    protoFloatF(20, d.StorageGB * 2), protoFloatF(21, d.StorageFreeGB * 2),
    str(22, d.OSVersion), protoSIntF(23, 60), protoSIntF(24, 10),
    protoSIntF(25, d.InstallMillis), protoSIntF(26, env.LaunchMillis + 540), protoSIntF(27, d.InstallMillis),
    protoSIntF(28, nowMillis), protoSIntF(29, 1),
    str(30, d.Model), str(31, d.Brand),
    pbString(32, NOT_SET), pbString(33, NOT_SET), pbString(34, NOT_SET),
    str(35, d.Brand), pbString(36, NOT_SET),
    protoSIntF(38, 3), protoSIntF(40, env.LaunchMillis),
  ]);
}
function medusaV5DeviceEmu(deviceID, env) {
  const parts = [protoSIntF(1, 1), pbString(3, '8662'), pbString(4, deviceID)];
  for (let tag = 5; tag <= 40; tag++) {
    if (tag === 5 || tag === 6 || (tag >= 11 && tag <= 13) || tag === 15 || tag === 22 || (tag >= 30 && tag <= 37)) parts.push(pbString(tag, NOT_SET));
    else if ((tag >= 7 && tag <= 10) || tag === 14 || (tag >= 23 && tag <= 25) || tag === 27 || tag === 29 || tag === 38) parts.push(protoSIntF(tag, -999999));
    else if (tag >= 16 && tag <= 21) parts.push(protoFloatF(tag, -999999));
    else if (tag === 26 || tag === 28 || tag === 40) parts.push(protoSIntF(tag, env.LaunchMillis));
  }
  return Buffer.concat(parts);
}
function medusaV5EnvMsg(ts, deviceID, env, rnd) {
  if (env.Device) {
    let uptime = ts - Math.floor(env.LaunchMillis / 1000);
    if (uptime < 1) uptime = 1;
    const version = env.Device.AppVersion === '' ? NOT_SET : env.Device.AppVersion;
    return Buffer.concat([
      protoSIntF(1, uptime), pbString(6, 'v04.10.03.04-bugfix'), protoSIntF(7, env.PID), pbString(8, env.Channel),
      pbBytes(12, medusaV5DeviceBlock(deviceID, env, ts * 1000 + (rnd.Message % 1000))),
      protoEmptyF(13), pbString(14, version), protoSIntF(15, env.PPID),
      protoSIntF(18, ts + env.Clock18), protoSIntF(19, ts + env.Clock19), protoSIntF(20, ts + env.Clock20),
    ]);
  }
  return Buffer.concat([
    pbString(6, 'v04.10.03.04-bugfix'), protoSIntF(7, env.PID), pbString(8, env.Channel),
    pbBytes(12, medusaV5DeviceEmu(deviceID, env)),
    protoEmptyF(13), pbString(14, NOT_SET), protoSIntF(15, env.PPID),
    protoSIntF(18, ts + env.Clock18), protoSIntF(19, ts + env.Clock19), protoSIntF(20, ts + env.Clock20),
  ]);
}
function medusaFlags(env) {
  return env.Device ? Buffer.from([0x04, 0x05, 0, 0, 0, 0, 0, 0]) : Buffer.from([0x08, 0, 0, 0, 0, 0, 0, 0]);
}
function medusaV5Message(input, deviceID, env, rnd) {
  const ts = input.ts;
  const unset = 694367;
  let counters = Buffer.concat([protoSIntF(1, unset), protoSIntF(2, unset), protoSIntF(3, unset), protoSIntF(5, unset)]);
  let appVersion = Buffer.alloc(0);
  if (env.Device) {
    counters = Buffer.concat([protoSIntF(1, nextMedusaCount()), protoSIntF(2, 5), protoSIntF(3, unset), protoSIntF(5, unset)]);
    appVersion = pbString(7, env.Device.AppVersion);
  }
  const json = '{"cmr":16777216,"cmr2":16777216,"un_h":' + env.UnH + ',"vpn":0,"sts":' + env.Sts + ',"kd":0,"fkd":' + env.Fkd + ',"pd":' + env.Pd + ',"lp":' + JSON.stringify(env.Lp) + ',"fl":' + JSON.stringify(env.Fl) + ',"dyn":"","do":0,"tk":true}';
  return Buffer.concat([
    pbBytes(1, PB_MAGIC), protoSIntF(2, 5), protoSIntF(3, rnd.Message),
    pbString(4, '8662'), pbString(5, deviceID), pbString(6, PB_LICENSE),
    appVersion,
    pbString(8, 'v04.10.03-ml-android'), protoSIntF(9, 0x040a0300),
    pbBytes(10, medusaFlags(env)),
    protoSIntF(12, ts), pbBytes(13, input.digest), pbBytes(14, input.querySM3.subarray(0, 6)),
    pbBytes(15, counters), protoSIntF(17, ts), pbString(20, 'none'), protoSIntF(21, env.Status),
    pbBytes(23, medusaV5EnvMsg(ts, deviceID, env, rnd)), pbString(24, json),
  ]);
}
function sealMedusaV5(message, input, rnd, flags) {
  const ts = input.ts;
  const { hash, seed } = keyHash(PB_SIGNKEY, rnd.Key);
  const transformed = Buffer.concat([flags, xmxor(message, hash)]);
  transformed.reverse();
  for (let i = 0; i < transformed.length; i++) transformed[i] ^= seed[(~i) & 3];
  const check = u32(0x18000001 | ((input.querySM3[0] & 63) << 14) | ((input.digest[0] & 63) << 8));
  const packed = Buffer.concat([Buffer.from([0xca]), le32(rnd.Packed), le32(check), transformed, Buffer.from([(rnd.Key >>> 16) & 255, (rnd.Key >>> 24) & 255])]);
  const key = md5Buf(PB_SIGNKEY.subarray(0, 16));
  const iv = md5Buf(PB_SIGNKEY.subarray(16, 32));
  const encrypted = encryptPlaybackV5(packed, key, iv, ts);
  const prefix = Buffer.concat([le32(5), PB_MAGIC]);
  for (let i = 0; i < prefix.length; i++) prefix[i] ^= (ts >>> ((i & 3) * 8)) & 255;
  return Buffer.concat([prefix, Buffer.from([rnd.Key & 255, (rnd.Key >>> 8) & 255, 0, 1]), encrypted]).toString('base64');
}
function assembleMedusaV5(input, deviceID, env, rnd) {
  return sealMedusaV5(medusaV5Message(input, deviceID, env, rnd), input, rnd, medusaFlags(env));
}
// Môi trường tiến trình (cố định từ lần ký đầu, như app thật).
let medusaEnvCache = null;
function processMedusaEnv() {
  if (!medusaEnvCache) {
    const now = Date.now();
    medusaEnvCache = {
      PID: 3000 + (now % 25000), PPID: 500 + (Math.floor(now / 25000) % 700),
      LaunchMillis: now, Clock18: 766353820, Clock19: 16, Clock20: -1072050540,
      Channel: 'xiaomi_8662_64', UnH: 2398682137, Sts: 27, Fkd: 1963693275, Pd: 1442983616,
      Lp: '2|520830913092|521433182354|2078052786776|1081701896',
      Fl: '0|0|2523408538|2586339478|997724116|0|0|0|0|606600138',
      Status: 369, Device: null,
    };
  }
  return medusaEnvCache;
}

// ================= PLAYBACK V5 (multi_video_model) =================
const PATH_PLAYBACK_V5 = '/novel/player/multi_video_model/player/v1';
function playbackV5Pairs(p) {
  const vc = '74332';
  return [
    ['device_platform', 'android'], ['os', 'android'], ['ssmix', 'a'], ['_rticket', ''],
    ['cdid', p.cdid], ['channel', DEVICE.channel], ['aid', APP_ID], ['app_name', 'novelread'],
    ['version_code', vc], ['version_name', '7.4.3.32'], ['manifest_version_code', vc], ['update_version_code', vc],
    ['resolution', DEVICE.resolution], ['dpi', DEVICE.dpi], ['device_type', DEVICE.model], ['device_brand', DEVICE.brand],
    ['language', 'zh'], ['os_api', DEVICE.osApi], ['os_version', DEVICE.osVersion], ['ac', 'wifi'],
    ['host_abi', 'arm64-v8a'], ['dragon_device_type', 'phone'], ['pv_player', vc],
    ['compliance_status', '0'], ['need_personal_recommend', '1'], ['player_so_load', '1'], ['is_android_pad_screen', '0'],
    ['iid', p.installId], ['device_id', p.deviceId],
  ];
}
function playbackV5Body(episodeId) {
  const json = JSON.stringify({
    biz_param: { detail_page_version: 0, device_level: 1, disable_digg_stat: false, disable_video_relate_book: false, need_all_video_definition: true, need_mp4_align: false, use_os_player: false, use_server_dns: false, video_platform: 1024 },
    dr_scene: 'player',
    mixed_video_id_map: { '1004': [String(episodeId)] },
  });
  return zlib.gzipSync(Buffer.from(json, 'utf8'));
}
function playbackUserAgent() {
  return `com.phoenix.read/74332 (Linux; U; Android ${DEVICE.osVersion}; zh_CN; ${DEVICE.model}; Build/${DEVICE.build}; Cronet/TTNetVersion:8d40f833 2026-03-03 QuicVersion:21ac1950 2025-11-18)`;
}
function signV5WithPairs(pairs, nowMillis, bodyBuf, status) {
  const ts = Math.floor(nowMillis / 1000);
  const slot = pairs.findIndex((kv) => kv[0] === '_rticket');
  let query = '';
  let input = null;
  for (let off = 0; off < 1024; off++) {
    if (slot >= 0) pairs[slot][1] = String(nowMillis + off);
    query = encodeQuery(pairs);
    input = newMedusaV5Input(query, bodyBuf, ts);
    if (input) break;
  }
  if (!input) throw new Error('playback V5: không rơi vào biến thể medusa tính được');
  const deviceID = queryValue(query, 'device_id');
  const env = { ...processMedusaEnv(), Status: status || 377, Device: medusaDeviceOf(query, deviceID) };
  const rnd = { Message: randU32() & 0x7fffffff, Key: randU32() & 0x7fffffff, Packed: randU32() & 0x7fffffff };
  const headers = {
    'x-khronos': String(ts),
    'x-helios': xHelios(ts, randU32()),
    'x-medusa': assembleMedusaV5(input, deviceID, env, rnd),
  };
  if (bodyBuf && bodyBuf.length) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
    headers['x-ss-stub'] = md5raw(bodyBuf).toString('hex').toUpperCase();
  }
  return { query, headers };
}
function signPlaybackV5(p, nowMillis, gzBody, status) {
  return signV5WithPairs(playbackV5Pairs(p), nowMillis, gzBody, status || 377);
}
function parsePlaybackModel(env, episodeId) {
  const data = env.data || {};
  let modelRaw = data.video_model;
  if (!modelRaw && data[episodeId]) modelRaw = data[episodeId].video_model;
  if (!modelRaw && data['1004'] && data['1004'][episodeId]) modelRaw = data['1004'][episodeId].video_model;
  if (!modelRaw) throw new Error('video_model: không thấy mô hình phát trong phản hồi');
  const model = typeof modelRaw === 'string' ? JSON.parse(modelRaw) : modelRaw;
  const seed = model.key_seed || '';
  let items = [];
  const vl = model.video_list;
  if (Array.isArray(vl)) items = vl;
  else if (vl && typeof vl === 'object') items = Object.keys(vl).sort().map((k) => ({ definition: k, ...vl[k] }));
  let audioUrl = '';
  if (!items.length && model.dynamic_video) {
    items = model.dynamic_video.dynamic_video_list || [];
    const audios = model.dynamic_video.dynamic_audio_list || [];
    if (audios.length) audioUrl = playbackURL(audios[0].main_url, seed);
  }
  const streams = [];
  let keyMaterial = '';
  for (const it of items) {
    const meta = it.video_meta || {};
    let url = '';
    for (const cand of [it.main_url, it.backup_url, it.backup_url_1, it.backup_url_2]) {
      if (!cand) continue;
      const dec = playbackURL(cand, seed);
      if (dec) { url = dec; break; }
    }
    let encInfo = it.encrypt_info;
    if (typeof encInfo === 'string') { try { encInfo = JSON.parse(encInfo); } catch (_) { encInfo = null; } }
    let spade = '';
    if (encInfo && encInfo.spade_a) spade = encInfo.spade_a;
    if (!spade && it.spade_a) spade = it.spade_a;
    if (!keyMaterial && spade) keyMaterial = spade;
    streams.push({
      url,
      definition: meta.definition || it.definition || '',
      codec: meta.codec_type || it.codec_type || '',
      width: meta.vwidth || it.vwidth || 0,
      height: meta.vheight || it.vheight || 0,
      size: meta.size || it.size || 0,
      protected: !!(spade || (encInfo && (encInfo.encrypt || encInfo.kid)) || it.kid || it.gear_des_key),
    });
  }
  const usable = streams.filter((s) => s.url);
  if (!usable.length) throw new Error('video_model: không có luồng nào dùng được');
  return { duration: model.video_duration || 0, keyMaterial, streams: usable, audioUrl };
}
// ---------- các route phát (kiến trúc nhiều route của hongguo-drama) ----------
// Thứ tự quét: preload (snssdk) -> video_tab GET -> player host b -> player host a
// -> video_model V5 host a -> video_model V5 host c -> legacy cũ. Header đường phát
// GIỮ GỌN như app thật (UA okhttp, chỉ khronos/helios/medusa/stub) — bản cũ bơm thêm
// x-ss-dp/lc/x-reading-request/Cookie vào mọi request phát.
const HOST_A = 'https://api5-normal-sinfonlinea.fqnovel.com';
const HOST_B = 'https://api5-normal-sinfonlineb.fqnovel.com';
const HOST_C = 'https://api5-normal-sinfonlinec.fqnovel.com';
const HOST_SNSSDK = 'https://reading.snssdk.com';
const PATH_PRELOAD = '/novel/player/multi_video_model/preload/v1';
const PATH_VIDEO_TAB = '/reading/bookapi/video_tab/multi_video_model/v1/';
function slimPlaybackHeaders(headers) {
  return { 'User-Agent': 'okhttp/4.12.0', 'Accept': 'application/json', ...headers };
}
async function fetchPlaybackV5On(host, p, episodeId, status) {
  const body = playbackV5Body(episodeId);
  const { query, headers } = signPlaybackV5(p, Date.now(), body, status || 377);
  const full = slimPlaybackHeaders(headers);
  full['Content-Encoding'] = 'gzip';
  const r = await httpRaw('POST', host + PATH_PLAYBACK_V5 + '?' + query, full, body, 30000);
  if (r.status < 200 || r.status >= 300) throw new Error('playback V5: HTTP ' + r.status);
  const env = checkBusiness(r.body, 'playback V5');
  return parsePlaybackModel(env, String(episodeId));
}
async function fetchPreload(p, episodeId) {
  const json = JSON.stringify({
    biz_param: { detail_page_version: 0, device_level: 2, disable_digg_stat: false, need_all_video_definition: true, need_mp4_align: false, use_os_player: false, use_server_dns: false, video_platform: 1024 },
    dr_scene: 'preload',
    mixed_video_id_map: { '1004': [String(episodeId)] },
  });
  const body = zlib.gzipSync(Buffer.from(json, 'utf8'));
  const { query, headers } = signPlaybackV5(p, Date.now(), body, 312);
  const full = slimPlaybackHeaders(headers);
  full['Content-Encoding'] = 'gzip';
  const r = await httpRaw('POST', HOST_SNSSDK + PATH_PRELOAD + '?' + query, full, body, 30000);
  if (r.status < 200 || r.status >= 300) throw new Error('preload: HTTP ' + r.status);
  const env = checkBusiness(r.body, 'preload');
  return parsePlaybackModel(env, String(episodeId));
}
// Hồ sơ đơn tập (video_tab + video_model): máy PGT-AN10 / HONOR, kênh vivo, Android 12,
// bản app 7.4.3.32 — đúng hồ sơ bề mặt đơn tập của app thật.
function singleEpPairs(p) {
  return [
    ['aid', APP_ID], ['app_name', 'novelread'], ['version_code', '74332'], ['version_name', '7.4.3.32'],
    ['manifest_version_code', '74332'], ['update_version_code', '74332'],
    ['channel', 'vivo_8662_64'], ['device_platform', 'android'], ['os', 'android'], ['ssmix', 'a'],
    ['device_type', 'PGT-AN10'], ['device_brand', 'HONOR'], ['os_version', '12'], ['os_api', '31'],
    ['language', 'zh'], ['ac', 'wifi'], ['host_abi', 'arm64-v8a'],
    ['iid', p.installId], ['cdid', p.cdid], ['device_id', p.deviceId], ['_rticket', ''],
  ];
}
async function fetchVideoTab(p, episodeId) {
  const pairs = [
    ['video_id', String(episodeId)], ['video_id_type', '0'], ['device_level', '1'],
    ['need_all_video_definition', '1'], ['video_platform', '1024'], ['source', '0'], ['from_video_id', ''],
    ...singleEpPairs(p),
  ];
  const { query, headers } = signV5WithPairs(pairs, Date.now(), Buffer.alloc(0), 377);
  const r = await httpRaw('GET', HOST_B + PATH_VIDEO_TAB + '?' + query, slimPlaybackHeaders(headers), null, 30000);
  if (r.status < 200 || r.status >= 300) throw new Error('video_tab: HTTP ' + r.status);
  const env = checkBusiness(r.body, 'video_tab');
  const data = env.data || {};
  const tab = data.video_model_data && data.video_model_data[String(episodeId)];
  if (!tab || !tab.video_model) throw new Error('video_tab: không thấy mô hình phát trong phản hồi');
  return parsePlaybackModel({ data: { video_model: tab.video_model } }, String(episodeId));
}
async function fetchVideoModelV5(host, p, episodeId) {
  const json = JSON.stringify({
    biz_param: { detail_page_version: 0, device_level: 3, disable_digg_stat: false, need_all_video_definition: true, need_mp4_align: false, source: 9, use_os_player: false, use_server_dns: false, video_platform: 3 },
    content_type: 1,
    video_id: String(episodeId),
  });
  const body = zlib.gzipSync(Buffer.from(json, 'utf8'));
  const { query, headers } = signV5WithPairs(singleEpPairs(p), Date.now(), body, 377);
  const full = slimPlaybackHeaders(headers);
  full['Content-Encoding'] = 'gzip';
  const r = await httpRaw('POST', host + PATH_PLAYBACK + '?' + query, full, body, 30000);
  if (r.status < 200 || r.status >= 300) throw new Error('video_model V5: HTTP ' + r.status);
  const env = checkBusiness(r.body, 'video_model V5');
  return parsePlaybackModel(env, String(episodeId));
}
