'use strict';
// Engine Bilibili RIÊNG của VidHoa — học theo kiến trúc BBDown / Bili23 / bilibili-API-collect,
// KHÔNG dùng binary ngoài, KHÔNG đăng nhập (chỉ phiên khách tự sinh buvid):
//   1) buvid3/buvid4 lấy từ API vân tay công khai (x/frontend/finger/spi) — danh tính khách.
//   2) Chữ ký WBI: khoá img/sub từ x/web-interface/nav, trộn bằng bảng hoán vị cố định,
//      ký MD5 (query đã sắp xếp + mixin_key) -> w_rid/wts. Khoá xoay mỗi ngày nên lấy tươi, cache theo ngày.
//   3) Kênh tác giả: x/space/wbi/arc/search (có ký WBI + tham số vân tay dm_*),
//      rớt thì dự phòng bằng feed động x/polymer/web-dynamic/v1/feed/space (không cần ký, ít bị chặn).
//   4) Luồng phát: x/player/wbi/playurl (có ký) -> DASH hình/tiếng riêng; rớt thì
//      x/player/playurl thường + try_look. Tải theo chunk Range 10MB (CDN Akamai chặn request nguyên file),
//      ghép bằng ffmpeg -c copy như yt-dlp vẫn làm.
//   5) Nhịp độ lịch sự + thử lại có giãn cách khi Bilibili trả mã kiểm soát rủi ro (-352/-401/-799/412).
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const REFERER = 'https://www.bilibili.com/';
const MIXIN_TAB = [46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52];
// Chuỗi vân tay WebGL (base64) mà client web thật gửi kèm arc/search — các bản cài đặt mã nguồn mở đều dùng dạng này.
const DM_IMG_STR = 'V2ViR0wgMS4wIChPcGVuR0wgRVMgMi4wIENocm9taXVtKQ';
const DM_COVER_IMG_STR = 'QU5HTEUgKEludGVsLCBJbnRlbChSKSBVSEQgR3JhcGhpY3MgNjMwICgweDAwMDA0QkMyKSBEaXJlY3QzRDExIHZzXzVfMCBwc181XzAsIEQzRDExKUdvb2dsZSBJbmMuIChJbnRlbC';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- HTTP helpers ----------------
function rawGet(url, headers = {}, registerReq) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': UA, Referer: REFERER, ...headers } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        return resolve(rawGet(new URL(res.headers.location, url).toString(), headers, registerReq));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    if (registerReq) registerReq(req);
    req.setTimeout(30000, () => req.destroy(new Error('Quá thời gian chờ khi gọi Bilibili')));
    req.on('error', reject);
  });
}

let buvidCache = null; // {b3, b4, at}
async function getBuvid() {
  if (buvidCache && Date.now() - buvidCache.at < 6 * 3600 * 1000) return buvidCache;
  try {
    const { body } = await rawGet('https://api.bilibili.com/x/frontend/finger/spi');
    const d = JSON.parse(body.toString('utf8'));
    if (d.code === 0 && d.data && d.data.b_3) {
      buvidCache = { b3: d.data.b_3, b4: d.data.b_4 || '', at: Date.now() };
      return buvidCache;
    }
  } catch (_) { /* rơi xuống buvid tự sinh */ }
  const rand = crypto.randomUUID().replace(/-/g, '').toUpperCase();
  buvidCache = { b3: rand + 'infoc', b4: '', at: Date.now() };
  return buvidCache;
}

async function cookieHeader() {
  const b = await getBuvid();
  return b.b4 ? `buvid3=${b.b3}; buvid4=${b.b4}` : `buvid3=${b.b3}`;
}

const RISK_CODES = [-352, -401, -799, 412];
async function getJSON(url, { signed = false, tries = 3 } = {}) {
  let full = url;
  if (signed) full = await signUrl(url);
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    if (i > 0) await sleep(2500 * i + Math.floor(Math.random() * 1200));
    const { status, body } = await rawGet(full, { Cookie: await cookieHeader() });
    let d = null;
    try { d = JSON.parse(body.toString('utf8')); } catch (_) {}
    if (status === 412) { lastErr = new Error('risk-412'); continue; }
    if (!d) throw new Error('Bilibili trả dữ liệu không đọc được (HTTP ' + status + ')');
    if (d.code === 0) return d.data;
    if (RISK_CODES.includes(d.code)) { lastErr = new Error('risk-' + d.code + ': ' + (d.message || '')); continue; }
    throw new Error('Bilibili từ chối: ' + (d.message || ('mã ' + d.code)));
  }
  throw new Error(riskMessage(lastErr));
}
function riskMessage(e) {
  const m = e && e.message ? e.message : '';
  if (/risk-/.test(m)) return 'Bilibili đang chặn tạm thời theo IP (kiểm soát rủi ro ' + m.replace('risk-', '').split(':')[0] + ') — chờ vài phút rồi thử lại, và đừng bấm tải dồn dập.';
  return m || 'Không gọi được Bilibili';
}

// ---------------- WBI signing ----------------
function getMixinKey(imgKey, subKey) {
  const raw = imgKey + subKey;
  return MIXIN_TAB.map((i) => raw[i]).join('').slice(0, 32);
}
let wbiCache = null; // {mixin, day}
async function getMixin() {
  const day = new Date().toISOString().slice(0, 10);
  if (wbiCache && wbiCache.day === day) return wbiCache.mixin;
  const { body } = await rawGet('https://api.bilibili.com/x/web-interface/nav', { Cookie: await cookieHeader() });
  const d = JSON.parse(body.toString('utf8'));
  const img = d && d.data && d.data.wbi_img;
  if (!img || !img.img_url || !img.sub_url) throw new Error('Không lấy được khoá ký WBI từ Bilibili');
  const pick = (u) => u.split('/').pop().split('.')[0];
  const mixin = getMixinKey(pick(img.img_url), pick(img.sub_url));
  wbiCache = { mixin, day };
  return mixin;
}
function encWbi(params, mixin, nowSec) {
  const p = { ...params, wts: nowSec || Math.floor(Date.now() / 1000) };
  const query = Object.keys(p).sort().map((k) => {
    const v = String(p[k]).replace(/[!'()*]/g, '');
    return encodeURIComponent(k) + '=' + encodeURIComponent(v);
  }).join('&');
  const wRid = crypto.createHash('md5').update(query + mixin).digest('hex');
  return query + '&w_rid=' + wRid;
}
async function signUrl(url) {
  const u = new URL(url);
  const params = {};
  u.searchParams.forEach((v, k) => { params[k] = v; });
  const signed = encWbi(params, await getMixin());
  return u.origin + u.pathname + '?' + signed;
}

// ---------------- Probe video ----------------
function parseBvid(url) {
  const m = String(url).match(/\/video\/(BV[0-9A-Za-z]+)/) || String(url).match(/\b(BV[0-9A-Za-z]{10,})\b/);
  return m ? m[1] : null;
}
async function probe(url, opts = {}) {
  const bvid = parseBvid(url);
  if (!bvid) throw new Error('Link Bilibili không có mã BV');
  const d = await getJSON('https://api.bilibili.com/x/web-interface/view?bvid=' + bvid);
  const pages = (d.pages || []).map((p) => ({ cid: p.cid, part: p.part, duration: p.duration || 0 }));
  const info = {
    id: bvid, title: d.title || bvid, uploader: (d.owner && d.owner.name) || '',
    uploaderId: d.owner ? String(d.owner.mid) : '', duration: d.duration || 0,
    thumbnail: d.pic || '', webpageUrl: 'https://www.bilibili.com/video/' + bvid,
    heights: [], isPlaylist: false, cid: pages.length ? pages[0].cid : d.cid, pages,
  };
  // Kiểm tra Hội viên chỉ khi được yêu cầu (đường dán link 1 video): gọi thêm playurl
  // của phần 1. KHÔNG bật cho đường bổ sung thông tin hàng loạt của kênh (hàng trăm
  // video, gọi dồn dập là bị 412).
  if (opts.vipCheck && info.cid) {
    try {
      const pd = await fetchPlayurl(bvid, info.cid);
      // So với thời lượng của PHẦN 1 (playurl chỉ nói về phần đang hỏi) — so với tổng
      // cả bộ nhiều phần là báo nhầm: video hợp tập 19 tiếng, phần 1 chiếm một nửa
      // tổng đã bị gắn cờ oan khi test thật 07/12.
      const pv = previewInfo(pd, (pages[0] && pages[0].duration) || info.duration);
      info.vipOnly = pv.preview;
      if (pv.heights.length) info.heights = pv.heights;
    } catch (_) {}
  }
  return info;
}

// ---------------- Probe channel (space) ----------------
function lengthToSec(s) {
  if (!s) return 0;
  const parts = String(s).split(':').map((x) => parseInt(x, 10) || 0);
  return parts.reduce((a, b) => a * 60 + b, 0);
}
async function channelTitle(mid) {
  try {
    const d = await getJSON('https://api.bilibili.com/x/space/wbi/acc/info?mid=' + mid + '&platform=web', { signed: true, tries: 1 });
    return d.name || '';
  } catch (_) { return ''; }
}
async function probeChannel(url, limit = 60) {
  const m = String(url).match(/space\.bilibili\.com\/(\d+)/) || String(url).match(/bilibili\.com\/(\d+)\/video/);
  if (!m) throw new Error('Không đọc được mã tác giả Bilibili từ link');
  const mid = m[1];
  let entries = [];
  try {
    const ps = 30;
    for (let pn = 1; entries.length < limit; pn++) {
      const q = 'https://api.bilibili.com/x/space/wbi/arc/search?mid=' + mid + '&pn=' + pn + '&ps=' + ps +
        '&order=pubdate&platform=web&web_location=1550101&order_avoided=true' +
        '&dm_img_list=[]&dm_img_str=' + DM_IMG_STR + '&dm_cover_img_str=' + DM_COVER_IMG_STR;
      const d = await getJSON(q, { signed: true });
      const list = (d.list && d.list.vlist) || [];
      for (const v of list) entries.push({
        id: v.bvid, title: v.title || v.bvid, url: 'https://www.bilibili.com/video/' + v.bvid,
        duration: lengthToSec(v.length), thumbnail: v.pic ? (v.pic.startsWith('//') ? 'https:' + v.pic : v.pic) : '',
      });
      if (!list.length || entries.length >= (d.page && d.page.count ? d.page.count : 0)) break;
      await sleep(900);
    }
  } catch (e) {
    // Đã kéo được vài trang rồi mới bị chặn: giữ phần đã có (đủ tên + ảnh) thay vì
    // bỏ hết để rơi xuống đường dự phòng nghèo dữ liệu.
    if (!entries.length) entries = await probeChannelViaDynamic(mid, limit, e);
  }
  if (!entries.length) throw new Error('Không kéo được video nào của tác giả này từ Bilibili');
  const title = await channelTitle(mid);
  return { channelId: mid, channelTitle: title || entries[0].title && '' || ('Tác giả ' + mid), entries: entries.slice(0, limit) };
}
// Dự phòng: feed động của space — endpoint này không cần ký WBI và ít bị chặn hơn arc/search
// (đúng ghi nhận trong issue yt-dlp #12013: bị chặn arc/search vẫn đọc được kênh qua /dynamic).
async function probeChannelViaDynamic(mid, limit, cause) {
  const out = [];
  let offset = '';
  for (let page = 0; page < 6 && out.length < limit; page++) {
    const q = 'https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/space?host_mid=' + mid +
      '&timezone_offset=-480&platform=web&features=itemOpusStyle' + (offset ? '&offset=' + encodeURIComponent(offset) : '');
    const d = await getJSON(q, { tries: 2 }).catch(() => null);
    if (!d || !Array.isArray(d.items)) break;
    for (const it of d.items) {
      const arc = it.modules && it.modules.module_dynamic && it.modules.module_dynamic.major && it.modules.module_dynamic.major.archive;
      if (arc && arc.bvid) out.push({
        id: arc.bvid, title: arc.title || arc.bvid, url: 'https://www.bilibili.com/video/' + arc.bvid,
        duration: lengthToSec(arc.duration_text), thumbnail: arc.cover || '',
      });
    }
    offset = d.offset || '';
    if (!d.has_more || !offset) break;
    await sleep(900);
  }
  if (!out.length && cause) throw cause;
  return out;
}

// ---------------- Playurl + download ----------------
async function fetchPlayurl(bvid, cid) {
  const attempts = [
    () => getJSON('https://api.bilibili.com/x/player/wbi/playurl?bvid=' + bvid + '&cid=' + cid + '&qn=80&fnver=0&fnval=4048&fourk=1&voice_balance=1&gaia_source=&isGaiaAvoided=false&web_location=1550101', { signed: true, tries: 2 }),
    () => getJSON('https://api.bilibili.com/x/player/playurl?bvid=' + bvid + '&cid=' + cid + '&qn=80&fnver=0&fnval=4048&fourk=1&try_look=1', { tries: 2 }),
  ];
  let lastErr = null;
  for (const fn of attempts) {
    try { const d = await fn(); if (d) return d; } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Bilibili không trả luồng phát cho video này');
}
// Video Hội viên (大会员): phiên khách không có quyền xem trọn — playurl chỉ cấp bản
// xem thử (~6 phút). Nhận biết qua cờ is_preview, hoặc timelength của luồng ngắn hơn
// hẳn thời lượng thật của video.
function previewInfo(d, fullDurationSec) {
  if (!d) return { preview: false, heights: [] };
  const tl = (d.timelength || 0) / 1000;
  const preview = d.is_preview === 1 || d.is_preview === true || (tl > 0 && fullDurationSec > 0 && tl < fullDurationSec * 0.7);
  const heights = d.dash && Array.isArray(d.dash.video) ? [...new Set(d.dash.video.map((v) => v.height).filter(Boolean))].sort((a, b) => a - b) : [];
  return { preview, heights };
}
async function getStreams(bvid, cid, quality, fullDurationSec = 0) {
  const d = await fetchPlayurl(bvid, cid);
  const picked = pickStreams(d, quality);
  if (!picked) throw new Error('Bilibili không trả luồng phát cho video này');
  picked.preview = previewInfo(d, fullDurationSec).preview;
  return picked;
}
function pickStreams(d, quality) {
  if (!d) return null;
  if (d.dash && Array.isArray(d.dash.video) && d.dash.video.length) {
    const maxH = quality || 1080;
    const vids = d.dash.video.filter((v) => (v.height || 0) <= Math.max(maxH, 360));
    const pool = (vids.length ? vids : d.dash.video).slice();
    // Ưu tiên AVC (ghép mp4 -c copy an toàn nhất), rồi tới độ cao, rồi băng thông
    const score = (v) => ((v.codecs || '').startsWith('avc1') ? 1e12 : 0) + (v.height || 0) * 1e7 + (v.bandwidth || 0);
    pool.sort((a, b) => score(b) - score(a));
    const auds = (d.dash.audio || []).slice().sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
    const mk = (s) => s ? { urls: [s.baseUrl || s.base_url, ...((s.backupUrl || s.backup_url) || [])].filter(Boolean), bandwidth: s.bandwidth || 0 } : null;
    return { video: mk(pool[0]), audio: mk(auds[0]), heights: [...new Set(d.dash.video.map((v) => v.height).filter(Boolean))].sort((a, b) => a - b) };
  }
  if (Array.isArray(d.durl) && d.durl.length) {
    return { video: { urls: d.durl.flatMap((x) => [x.url, ...((x.backup_url) || [])]).filter(Boolean), bandwidth: 0 }, audio: null, heights: [] };
  }
  return null;
}

// Tải 1 luồng theo chunk Range 10MB — CDN Bilibili trả 567 cho request nguyên file từ ngoài Trung Quốc.
// cancelState {cancelled, req}: tạm dừng/hủy từ hàng đợi phá request đang chạy và
// chặn vòng lặp chunk — trước đây pha tải Bilibili không đăng ký proc nào nên
// bấm Tạm dừng không có tác dụng gì.
async function downloadStream(urls, dest, onBytes, cancelState) {
  let lastErr = null;
  for (const url of urls) {
    if (cancelState && cancelState.cancelled) throw new Error('Đã tạm dừng');
    try {
      await downloadOneUrl(url, dest, onBytes, cancelState);
      return;
    } catch (e) {
      if (cancelState && cancelState.cancelled) { try { fs.unlinkSync(dest); } catch (_) {} throw e; }
      lastErr = e; try { fs.unlinkSync(dest); } catch (_) {}
    }
  }
  throw lastErr || new Error('Không tải được luồng video từ CDN Bilibili');
}
async function downloadOneUrl(url, dest, onBytes, cancelState) {
  const CHUNK = 10 * 1024 * 1024;
  const cookie = await cookieHeader();
  // Ghi đồng bộ từng chunk (body đã nằm trong RAM): file trên đĩa luôn hoàn chỉnh
  // tới byte cuối cùng đã nhận trước khi bước ghép đọc nó — bản cũ đóng write
  // stream rồi return ngay, mux có thể đọc file chưa ghi xong.
  fs.writeFileSync(dest, Buffer.alloc(0));
  let pos = 0; let total = 0;
  for (;;) {
    if (cancelState && cancelState.cancelled) throw new Error('Đã tạm dừng');
    const end = pos + CHUNK - 1;
    const { status, headers, body } = await rawGet(url, { Cookie: cookie, Range: 'bytes=' + pos + '-' + end },
      cancelState ? (req) => { cancelState.req = req; } : undefined);
    if (status === 200 && pos === 0) { // máy chủ bỏ qua Range — nhận cả file
      total = parseInt(headers['content-length'] || '0', 10);
      if (total && body.length < total) throw new Error('Luồng tải về chưa đủ dữ liệu (' + body.length + '/' + total + ' byte)');
      fs.appendFileSync(dest, body); pos = body.length; total = total || body.length;
      if (onBytes) onBytes(pos, total);
      break;
    }
    if (status !== 206) throw new Error('CDN Bilibili trả HTTP ' + status + ' khi tải');
    const cr = /bytes \d+-\d+\/(\d+)/.exec(headers['content-range'] || '');
    if (cr) total = parseInt(cr[1], 10);
    if (!body.length) {
      if (total && pos < total) throw new Error('Luồng tải về bị đứt giữa chừng (' + pos + '/' + total + ' byte)');
      break;
    }
    fs.appendFileSync(dest, body); pos += body.length;
    if (onBytes) onBytes(pos, total);
    if (total && pos >= total) break;
    if (body.length < CHUNK && !total) break;
  }
  if (!pos) throw new Error('Luồng tải về rỗng');
  if (total && pos < total) throw new Error('Luồng tải về chưa đủ dữ liệu (' + pos + '/' + total + ' byte)');
}

async function download(url, opts) {
  const { outDir, quality = 1080, audioOnly = false, onProgress, registerProc, log } = opts;
  const ytdlp = require('./ytdlp');
  fs.mkdirSync(outDir, { recursive: true });
  // Đăng ký tay cầm hủy NGAY từ đầu (kể cả lúc probe/lấy luồng) để Tạm dừng/Hủy
  // ở hàng đợi luôn có tác dụng; lúc ghép, mux đăng ký tiến trình ffmpeg thay thế.
  const cancelState = { cancelled: false, req: null };
  if (registerProc) registerProc({ kill: () => { cancelState.cancelled = true; if (cancelState.req) { try { cancelState.req.destroy(new Error('Đã tạm dừng')); } catch (_) {} } } });
  const throwIfCancelled = () => { if (cancelState.cancelled) throw new Error('Đã tạm dừng'); };
  const info = await probe(url);
  throwIfCancelled();
  if (!info.cid) throw new Error('Video này không có luồng phát (có thể đã bị xoá hoặc giới hạn vùng)');
  const streams = await getStreams(info.id, info.cid, quality, (info.pages && info.pages[0] && info.pages[0].duration) || info.duration);
  throwIfCancelled();
  if (streams.preview && opts.onPreview) { try { opts.onPreview(); } catch (_) {} }
  const safe = (info.title || info.id).replace(/[\\/:*?"<>|]/g, '').slice(0, 80).trim() || info.id;
  const finalPath = path.join(outDir, safe + ' [' + info.id + '].mp4');
  const tmpV = finalPath + '.video.tmp';
  const tmpA = finalPath + '.audio.tmp';
  // Ghép vào file .part rồi mới đổi tên đè file đích: ghép lỗi/tạm dừng không
  // phá file tốt đã tải từ lần trước, và không để lại file dở trong thư mục tải.
  const partPath = finalPath + '.part.mp4';
  let doneBytes = 0; let totalBytes = 0;
  const report = () => { if (onProgress && totalBytes) onProgress({ percent: Math.min(99, (doneBytes / totalBytes) * 100), speed: '', eta: '', filename: finalPath }); };
  try {
    if (audioOnly) {
      if (!streams.audio) throw new Error('Video này không có luồng tiếng riêng');
      await downloadStream(streams.audio.urls, tmpA, (n, t) => { doneBytes = n; totalBytes = t; report(); }, cancelState);
      throwIfCancelled();
      const ff = await ytdlp.ensureFfmpeg(log);
      const mp3Path = finalPath.replace(/\.mp4$/, '.mp3');
      const mp3Part = mp3Path + '.part.mp3';
      try {
        await mux([tmpA], mp3Part, ff, registerProc, true, onProgress);
        throwIfCancelled();
        fs.renameSync(mp3Part, mp3Path);
      } catch (e) { try { fs.unlinkSync(mp3Part); } catch (_) {} throw e; }
      return mp3Path;
    }
    const jobs = [];
    if (streams.video) jobs.push({ s: streams.video, dest: tmpV, got: 0, tot: 0 });
    if (streams.audio) jobs.push({ s: streams.audio, dest: tmpA, got: 0, tot: 0 });
    for (const j of jobs) {
      throwIfCancelled();
      await downloadStream(j.s.urls, j.dest, (n, t) => {
        j.got = n; if (t) j.tot = t;
        doneBytes = jobs.reduce((a, x) => a + x.got, 0);
        totalBytes = jobs.reduce((a, x) => a + (x.tot || x.got), 0);
        report();
      }, cancelState);
    }
    throwIfCancelled();
    const ff = await ytdlp.ensureFfmpeg(log);
    const inputs = jobs.map((j) => j.dest);
    try {
      await mux(inputs, partPath, ff, registerProc, false, onProgress);
      throwIfCancelled();
      fs.renameSync(partPath, finalPath);
    } catch (e) { try { fs.unlinkSync(partPath); } catch (_) {} throw e; }
    return finalPath;
  } finally {
    for (const f of [tmpV, tmpA]) try { fs.unlinkSync(f); } catch (_) {}
  }
}
function mux(inputs, out, ff, registerProc, audioOnly, onProgress) {
  return new Promise((resolve, reject) => {
    const args = ['-y'];
    for (const i of inputs) args.push('-i', i);
    if (audioOnly) args.push('-vn', '-c:a', 'libmp3lame', '-q:a', '2');
    else args.push('-c', 'copy');
    args.push(out);
    // Báo giai đoạn xử lý + % ghép thật (Duration/time của ffmpeg) cho hàng đợi.
    if (onProgress) onProgress({ percent: 0, phase: 'processing', speed: '', eta: '' });
    const child = spawn(ff, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    if (registerProc) registerProc(child);
    let err = ''; let durSec = 0; let lastPct = -1;
    child.stderr.on('data', (d) => {
      err += d;
      if (!onProgress) return;
      const s = d.toString();
      const dm = /Duration: (\d+):(\d+):([\d.]+)/g;
      let m; while ((m = dm.exec(s))) durSec = Math.max(durSec, (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]));
      if (!durSec) return;
      const tm = /time=(\d+):(\d+):([\d.]+)/.exec(s);
      if (!tm) return;
      const pct = Math.min(99, Math.floor((((+tm[1]) * 3600 + (+tm[2]) * 60 + parseFloat(tm[3])) / durSec) * 100));
      if (pct !== lastPct) { lastPct = pct; onProgress({ percent: pct, phase: 'processing', speed: '', eta: '' }); }
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error('Ghép hình+tiếng thất bại (ffmpeg lỗi ' + code + ')'))));
  });
}

// ---------------- Tìm kiếm (cho thanh tìm chung của app) ----------------
function stripEm(s) { return String(s || '').replace(/<[^>]+>/g, ''); }
async function searchAll(keyword) {
  const kw = encodeURIComponent(String(keyword || '').trim());
  const out = { bangumi: [], videos: [], bangumiError: '', videosError: '' };
  try {
    const d = await getJSON('https://api.bilibili.com/x/web-interface/search/type?search_type=media_bangumi&keyword=' + kw + '&page=1');
    out.bangumi = (d.result || []).map((r) => ({
      seasonId: r.season_id, title: stripEm(r.title), cover: r.cover || '',
      eps: r.ep_size || 0, score: (r.media_score && r.media_score.score) || '',
      indexShow: r.index_show || '',
    }));
  } catch (e) { out.bangumiError = e.message; }
  try {
    const d = await getJSON('https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=' + kw + '&page=1');
    out.videos = (d.result || []).slice(0, 20).map((r) => ({
      bvid: r.bvid, title: stripEm(r.title), cover: r.pic || '',
      author: r.author || '', mid: r.mid || '', duration: r.duration || '', play: r.play || 0,
    }));
  } catch (e) { out.videosError = e.message; }
  return out;
}

module.exports = { probe, probeChannel, download, getStreams, parseBvid, searchAll, _test: { getMixinKey, encWbi, lengthToSec, parseBvid, fetchPlayurl, previewInfo } };
