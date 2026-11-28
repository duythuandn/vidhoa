'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, session } = require('electron');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const parse = require('./engine/parse');
const ytdlp = require('./engine/ytdlp');
const ks = require('./engine/kuaishou');
const catalog = require('./engine/catalog');
const hongguo = require('./engine/hongguo');
const hongguoApi = require('./engine/hongguo_api');

// ---------- Kho dữ liệu (JSON trong userData) ----------
function dataDir() { const d = app.getPath('userData'); fs.mkdirSync(d, { recursive: true }); return d; }
function readJson(name, fallback) { try { return JSON.parse(fs.readFileSync(path.join(dataDir(), name), 'utf-8')); } catch (_) { return fallback; } }
function writeJson(name, v) { fs.writeFileSync(path.join(dataDir(), name), JSON.stringify(v, null, 1)); }

function settings() {
  return Object.assign({ downloadDir: path.join(app.getPath('downloads'), 'VidHoa'), quality: 1080, concurrency: 2, cookiesFromBrowser: '', dubaiDir: '' }, readJson('settings.json', {}));
}

// ---------- Hàng đợi tải ----------
const queue = []; // {id,url,platform,title,thumbnail,status,percent,speed,eta,file,error,audioOnly,quality,proc}
let running = 0;
let win = null;
function pushState() { if (win) win.webContents.send('state', snapshot()); }
function fileUrl(p) { return 'file://' + p.split('/').map(encodeURIComponent).join('/'); }
function snapshot() {
  return { queue: queue.map(({ proc, ...rest }) => rest), library: readJson('library.json', []).map((x) => ({ ...x, thumbUrl: x.thumb ? fileUrl(x.thumb) : '' })), authors: readJson('authors.json', []), history: readJson('history.json', []), settings: settings() };
}

function addHistory(item) { const h = readJson('history.json', []); h.unshift(item); writeJson('history.json', h.slice(0, 500)); }
function addLibrary(item) { const lib = readJson('library.json', []); if (!lib.some((x) => x.file === item.file)) { lib.unshift(item); writeJson('library.json', lib.slice(0, 2000)); } ensureThumb(item); }

// ---------- Ảnh bìa tự cắt từ file video (video bắt qua mạng/Kuaishou/Douyin thường không có sẵn ảnh bìa) ----------
const thumbBusy = new Set();
function ensureThumb(item) {
  if (!item || !item.file || item.thumb || thumbBusy.has(item.file)) return;
  if (!fs.existsSync(item.file)) return;
  const dir = path.join(dataDir(), 'thumbs'); fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, Buffer.from(item.file).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(-42) + '.jpg');
  if (fs.existsSync(out)) { setLibThumb(item.file, out); if (item.suspectV !== 2) checkSuspect(item.file); return; }
  thumbBusy.add(item.file);
  execFile(ytdlp.ffmpegPath(), ['-y', '-ss', '00:00:01', '-i', item.file, '-frames:v', '1', '-q:v', '3', out], { timeout: 45000 }, (err) => {
    thumbBusy.delete(item.file);
    if (!err && fs.existsSync(out)) { setLibThumb(item.file, out); checkSuspect(item.file); }
  });
}
function setLibThumb(file, thumb) {
  const lib = readJson('library.json', []);
  const it = lib.find((x) => x.file === file);
  if (it && !it.thumb) { it.thumb = thumb; writeJson('library.json', lib); pushState(); }
}
function updateLib(file, patch) {
  const lib = readJson('library.json', []);
  const it = lib.find((x) => x.file === file);
  if (it) { Object.assign(it, patch); writeJson('library.json', lib); pushState(); }
}
// Kiểm tra "video đen/xám" bằng ĐO ĐIỂM ẢNH THẬT (bản cũ đo dung lượng JPEG đã trượt
// 2 file rác thật trên máy Tiến ngày 28/11 — nhiễu xám nén JPEG vẫn nặng, slate xám
// phẳng thì khung giây 4 lệch ngưỡng): trích 3 khung nhỏ xám ở giây 1/2/5 rồi tính —
// slate trơn: phương sai ~0 ở mọi khung; nhiễu ngẫu nhiên: hai khung cách 1 giây
// khác nhau gần như hoàn toàn; hình thật: có cấu trúc và hai khung liên tiếp giống nhau.
function frameRaw(file, sec) {
  return new Promise((res) => {
    const dir = path.join(dataDir(), 'thumbs'); fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, 'raw-' + process.pid + '-' + Math.floor(Math.random() * 1e9) + '.gray');
    execFile(ytdlp.ffmpegPath(), ['-y', '-ss', '00:00:' + String(sec).padStart(2, '0'), '-i', file, '-frames:v', '1', '-vf', 'scale=48:48,format=gray', '-f', 'rawvideo', out], { timeout: 45000 }, (err) => {
      let buf = null;
      try { if (!err && fs.existsSync(out)) buf = fs.readFileSync(out); } catch (_) {}
      try { fs.unlinkSync(out); } catch (_) {}
      res(buf);
    });
  });
}
function frameStats(buf) {
  if (!buf || !buf.length) return null;
  let sum = 0; for (const b of buf) sum += b;
  const mean = sum / buf.length;
  let v = 0; for (const b of buf) v += (b - mean) * (b - mean);
  return { mean, var: v / buf.length };
}
async function framesBlank(file) {
  const b1 = await frameRaw(file, 1);
  const b2 = await frameRaw(file, 2);
  const b5 = await frameRaw(file, 5);
  const bufs = [b1, b2, b5].filter(Boolean);
  if (!bufs.length) return false; // không trích được khung -> không kết luận
  const stats = bufs.map(frameStats);
  if (stats.every((s) => s.var < 10)) return true; // mọi khung đều trơn một màu (slate đen/xám)
  if (b1 && b2 && b1.length === b2.length) {
    const s1 = frameStats(b1);
    let d = 0; for (let i = 0; i < b1.length; i++) d += Math.abs(b1[i] - b2[i]);
    const mad = d / b1.length;
    if (s1 && s1.var > 40 && mad > 30) return true; // nhiễu ngẫu nhiên (khung sau không liên quan khung trước)
  }
  return false;
}
function probeDurationSec(file) {
  return new Promise((res) => execFile(ytdlp.ffmpegPath(), ['-i', file], { timeout: 30000 }, (_e, _o, stderr) => {
    const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr || '');
    res(m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : 0);
  }));
}
// Cổng kiểm chứng sau tải (trị dứt điểm vụ bắt nhầm luồng): file phải ĐỦ DÀI (chặn bản
// xem thử 10 giây của Hongguo) và HÌNH KHÔNG ĐEN/XÁM. Không đạt -> runJob tự thử luồng
// dự phòng tiếp theo thay vì giao file hỏng cho người dùng.
async function verifyDownload(file, minDur) {
  if (minDur) {
    const d = await probeDurationSec(file);
    if (d && d < minDur) return { ok: false, reason: 'chỉ dài ' + Math.round(d) + ' giây — nghi bản xem thử hoặc luồng lỗi' };
  }
  if (await framesBlank(file)) return { ok: false, reason: 'hình đen/xám hoặc bị xáo trộn — luồng rác hoặc luồng mã hoá chống tải' };
  return { ok: true };
}
async function checkSuspect(file) {
  const blank = await framesBlank(file);
  updateLib(file, { suspect: blank, suspectChecked: true, suspectV: 2 });
}
function backfillThumbs() {
  for (const it of readJson('library.json', [])) {
    ensureThumb(it);
    // suspectV: bản kiểm chứng đo điểm ảnh là v2 — file nào mới đo bằng cách cũ (đo dung
    // lượng JPEG, đã trượt file rác) thì đo lại bằng cách mới khi mở app.
    if (it.thumb && it.suspectV !== 2) checkSuspect(it.file);
  }
}

// Tải bằng ffmpeg: luồng playlist (m3u8/mpd) nó tự ghép các đoạn; luồng track rời
// kiểu DASH của Hongguo (media-video-*/media-audio-* — file mp4 THẬT nhưng URL không
// có đuôi) thì truyền thêm audioUrl để ghép hình + tiếng thành 1 file hoàn chỉnh.
function downloadPlaylist(url, outPath, referer, registerProc, audioUrl, onProgress, decKey) {
  return new Promise((resolve, reject) => {
    // -rw_timeout: CDN đứng im quá 20 giây là cắt ngay (bản cũ ffmpeg treo vô hạn ở bước
    // dò luồng thứ 2 vì thiếu Referer — job đứng 0% mãi, đã dính thật 28/11).
    // decKey: luồng mã hoá CENC (Hongguo protectedPlayback) — ffmpeg giải mã ngay khi ghép.
    const args = ['-y', '-rw_timeout', '20000000'];
    if (decKey) args.push('-decryption_key', decKey);
    if (referer) args.push('-headers', 'Referer: ' + referer + '\r\n');
    args.push('-i', url);
    if (audioUrl) {
      if (decKey) args.push('-decryption_key', decKey);
      if (referer) args.push('-headers', 'Referer: ' + referer + '\r\n');
      args.push('-i', audioUrl);
    }
    args.push('-c', 'copy', '-bsf:a', 'aac_adtstoasc', outPath);
    const proc = spawn(ytdlp.ffmpegPath(), args, { windowsHide: true });
    if (registerProc) registerProc(proc);
    let errTail = ''; let durSec = 0; let killed = false;
    const watchdog = setTimeout(() => { killed = true; try { proc.kill('SIGKILL'); } catch (_) {} }, 240000);
    proc.stderr.on('data', (d) => {
      const s = d.toString();
      errTail = (errTail + s).slice(-800);
      if (!durSec) { const dm = /Duration: (\d+):(\d+):([\d.]+)/.exec(s); if (dm) durSec = (+dm[1]) * 3600 + (+dm[2]) * 60 + parseFloat(dm[3]); }
      if (durSec && onProgress) {
        const tm = /time=(\d+):(\d+):([\d.]+)/.exec(s);
        if (tm) { const t = (+tm[1]) * 3600 + (+tm[2]) * 60 + parseFloat(tm[3]); onProgress({ percent: Math.min(99, Math.round((t / durSec) * 100)) }); }
      }
    });
    proc.on('error', (e) => { clearTimeout(watchdog); reject(e); });
    proc.on('close', (code) => {
      clearTimeout(watchdog);
      if (code === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 100000) resolve(outPath);
      else {
        grabLog({ kind: 'ffmpeg-fail', code, killed, tail: errTail.slice(-300) });
        reject(new Error(killed ? 'Tải quá lâu (quá 4 phút) — máy chủ luồng không phản hồi' : 'Không ghép được luồng video (ffmpeg lỗi ' + code + ')'));
      }
    });
  });
}

// Giải mã CENC cho file đã tải xong (luồng Hongguo bị mã hoá): ffmpeg đọc bằng
// -decryption_key rồi chép thẳng ra file sạch, thay thế file mã hoá.
function decryptFile(file, decKey, referer) {
  return new Promise((resolve, reject) => {
    const tmp = file + '.dec.mp4';
    const args = ['-y', '-rw_timeout', '20000000', '-decryption_key', decKey, '-i', file, '-c', 'copy', tmp];
    const proc = spawn(ytdlp.ffmpegPath(), args, { windowsHide: true });
    let errTail = ''; let killed = false;
    const watchdog = setTimeout(() => { killed = true; try { proc.kill('SIGKILL'); } catch (_) {} }, 240000);
    proc.stderr.on('data', (d) => { errTail = (errTail + d.toString()).slice(-500); });
    proc.on('error', (e) => { clearTimeout(watchdog); reject(e); });
    proc.on('close', (code) => {
      clearTimeout(watchdog);
      if (code === 0 && fs.existsSync(tmp) && fs.statSync(tmp).size > 100000) {
        try { fs.renameSync(tmp, file); resolve(file); return; } catch (e) { reject(e); return; }
      }
      try { fs.unlinkSync(tmp); } catch (_) {}
      grabLog({ kind: 'decrypt-fail', code, killed, tail: errTail.slice(-300) });
      reject(new Error('Giải mã CENC thất bại (ffmpeg lỗi ' + code + ')'));
    });
  });
}

async function runJob(job) {
  job.status = 'downloading'; job.error = ''; pushState();
  const s = settings();
  const outDir = s.downloadDir;
  const common = job.cookiesFile ? { cookiesFile: job.cookiesFile } : { cookiesFromBrowser: s.cookiesFromBrowser || undefined };
  try {
    let file;
    if (job.directUrl) {
      // Link file trực tiếp (Kuaishou SSR, hoặc bắt từ trình duyệt nhúng khi yt-dlp không bóc được — vd Douyin).
      // TRỊ DỨT ĐIỂM vụ bắt nhầm luồng: thử lần lượt các luồng ứng viên (chính + dự phòng),
      // mỗi file tải xong đều qua cổng kiểm chứng (độ dài + hình không đen/xám) mới được nhận.
      // Luồng nào hỏng thì tự chuyển luồng kế; tất cả đều hỏng thì vẫn giao file đầu tiên
      // nhưng gắn cờ "nghi lỗi hình" trong thư viện, thay vì báo tải thất bại.
      const safe = (job.title || job.platform || 'video').replace(/[\\/:*?"<>|]/g, '').slice(0, 80) || 'video';
      const referer = { douyin: 'https://www.douyin.com/', xiaohongshu: 'https://www.xiaohongshu.com/', kuaishou: 'https://www.kuaishou.com/', bilibili: 'https://www.bilibili.com/', hongguo: 'https://hongguoduanju.com/', web: '' }[job.platform] || '';
      const outPath = path.join(outDir, safe + ' [' + job.id + '].mp4');
      const cands = [job.directUrl, ...((job.altUrls || []).filter((u) => u && u !== job.directUrl))].slice(0, 4);
      let lastErr = null; let badFile = null;
      file = null;
      for (const cand of cands) {
        try {
          const isStream = /\.(m3u8|mpd)(\?|$)/i.test(cand) || /\/media-(video|audio)-/i.test(cand) || !!job.audioUrl;
          if (isStream) {
            const au = (job.audioUrl && (cand === cands[0] || /\/media-video-/i.test(cand))) ? job.audioUrl : undefined;
            await downloadPlaylist(cand, outPath, referer, (proc) => { job.proc = proc; }, au, (p) => { job.percent = p.percent; pushState(); }, job.decKey || undefined);
          } else {
            await ks.downloadDirect(cand, outPath,
              (p) => { job.percent = p.percent; job.speed = p.speed; pushState(); },
              (proc) => { job.proc = proc; },
              referer ? { Referer: referer } : undefined);
            if (job.decKey) await decryptFile(outPath, job.decKey, referer);
          }
          const v = await verifyDownload(outPath, job.minDur || 0);
          if (v.ok) { file = outPath; break; }
          lastErr = new Error('Luồng tải về không đạt kiểm chứng: ' + v.reason);
          if (!badFile) { badFile = outPath + '.bad'; try { fs.renameSync(outPath, badFile); } catch (_) { badFile = null; } }
          else { try { fs.unlinkSync(outPath); } catch (_) {} }
        } catch (e) {
          lastErr = e;
          try { fs.unlinkSync(outPath); } catch (_) {}
        }
      }
      if (!file) {
        if (badFile && fs.existsSync(badFile)) {
          try { fs.renameSync(badFile, outPath); } catch (_) {}
          file = outPath; job.suspect = true;
        } else throw lastErr || new Error('Không tải được video từ trang này');
      }
    } else {
      file = await ytdlp.download(job.url, {
        outDir, quality: job.quality || s.quality, audioOnly: job.audioOnly, ...common,
        onProgress: (p) => { job.percent = p.percent; job.speed = p.speed; job.eta = p.eta; pushState(); },
        registerProc: (c) => { job.proc = c; },
      });
    }
    job.status = 'done'; job.percent = 100; job.file = file;
    const item = { title: job.title, platform: job.platform, url: job.url, file, thumbnail: job.thumbnail || '', downloadedAt: new Date().toISOString(), seriesId: job.seriesId || null, suspect: !!job.suspect, suspectChecked: !!job.suspect };
    addLibrary(item); addHistory({ ...item, ok: true });
  } catch (e) {
    if (job.status === 'paused') { pushState(); return; }
    job.status = 'error'; job.error = e.message || String(e);
    addHistory({ title: job.title, platform: job.platform, url: job.url, ok: false, error: job.error, downloadedAt: new Date().toISOString() });
  } finally {
    job.proc = null; running--; pump(); pushState();
  }
}
function pump() {
  const s = settings();
  while (running < (s.concurrency || 2)) {
    const job = queue.find((j) => j.status === 'queued');
    if (!job) break;
    running++; runJob(job);
  }
}
function enqueue(data) {
  const job = { id: data.id || ('j' + Date.now() + Math.floor(Math.random() * 999)), status: 'queued', percent: 0, speed: '', eta: '', ...data };
  if (job.directUrl) grabLog({ kind: 'enqueue', platform: job.platform || '', page: truncUrl(job.url || ''), direct: truncUrl(job.directUrl), alts: (job.altUrls || []).map(truncUrl) });
  queue.unshift(job); pump(); pushState();
  return job.id;
}

// ---------- IPC ----------
ipcMain.handle('catalog', async (_e, seasonType, page) => catalog.listSeries(seasonType, page || 1));
ipcMain.handle('popular', async (_e, page) => catalog.listPopular(page || 1));
ipcMain.handle('season', async (_e, seasonId) => catalog.seasonDetail(seasonId));
ipcMain.handle('hongguo-list', async () => hongguo.listHome());
ipcMain.handle('hongguo-series', async (_e, id) => hongguo.seriesDetail(id));
let hgApiReady = false;
ipcMain.handle('hongguo-resolve', async (_e, seriesId, epN) => {
  if (!hgApiReady) { hongguoApi.init({ profilePath: path.join(dataDir(), 'hongguo-device.json'), logger: (e) => grabLog(e) }); hgApiReady = true; }
  return hongguoApi.getEpisodeStream(String(seriesId), epN);
});
ipcMain.handle('get-state', () => snapshot());

ipcMain.handle('probe-link', async (_e, text) => {
  const urls = parse.extractUrls(text);
  if (!urls.length) throw new Error('Không thấy link nào trong nội dung đã dán.');
  const url = urls[0];
  const platform = parse.detectPlatform(url);
  if (parse.isChannelUrl(url) || platform.id === 'bilibili' && /space\.bilibili/.test(url)) {
    const ch = await ytdlp.probeChannel(url, 60);
    return { kind: 'channel', platform: platform.id, platformName: platform.name, url, ...ch };
  }
  if (platform.id === 'kuaishou') {
    const info = await ks.probe(url);
    return { kind: 'video', platform: platform.id, platformName: platform.name, url, ...info };
  }
  const info = await ytdlp.probe(url, { cookiesFromBrowser: settings().cookiesFromBrowser || undefined });
  if (info.isPlaylist) { const ch = await ytdlp.probeChannel(url, 60); return { kind: 'channel', platform: platform.id, platformName: platform.name, url, ...ch }; }
  return { kind: 'video', platform: platform.id, platformName: platform.name, url, ...info };
});

ipcMain.handle('enqueue', (_e, data) => enqueue(data));

// ---------- Trình duyệt nhúng (phiên khách, KHÔNG đăng nhập) ----------
// Webview dùng partition persist:guest — cookie khách (vd ttwid của Douyin) tự sinh khi lướt và được giữ lại giữa các lần mở app.
// Khi bấm "Tải video ở trang này": xuất cookie khách của phiên lướt thành file Netscape rồi đưa cho yt-dlp — đúng cơ chế "fresh cookies, not necessarily logged in".
async function exportGuestCookies(pageUrl) {
  try {
    const host = new URL(pageUrl).hostname;
    const root = host.split('.').slice(-2).join('.');
    const ses = session.fromPartition('persist:guest');
    const cookies = await ses.cookies.get({ domain: root });
    if (!cookies.length) return null;
    const lines = ['# Netscape HTTP Cookie File'];
    for (const c of cookies) {
      const domain = c.domain.startsWith('.') ? c.domain : '.' + c.domain;
      lines.push([domain, 'TRUE', c.path || '/', c.secure ? 'TRUE' : 'FALSE', c.expirationDate ? Math.floor(c.expirationDate) : 0, c.name, c.value].join('\t'));
    }
    const file = path.join(app.getPath('userData'), 'bin', 'guest-cookies.txt');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, lines.join('\n') + '\n');
    return file;
  } catch (_) { return null; }
}
// ---------- Bắt link media ở tầng mạng của phiên lướt ----------
// yt-dlp bị Douyin chặn ở dấu vân tay request dù có cookie — nhưng webview là Chromium thật được Douyin tin,
// video phát được thì file của nó chắc chắn đã chạy qua mạng. Ghi lại các URL media gần nhất để nút Tải dùng.
const mediaMap = new Map(); // url -> {url, firstAt, lastAt, hits}
function noteMedia(url) {
  if (!url || !/^https?:\/\//.test(url)) return;
  if (!(/douyinvod|365yg|video\/tos|mime_type=video|media-video|media-audio/i.test(url) || /\.(mp4|m4s|mp3|m3u8|mpd)(\?|$)/i.test(url))) return;
  const base = url.split('&range=')[0];
  const now = Date.now();
  const cur = mediaMap.get(base);
  if (cur) { cur.lastAt = now; cur.hits += 1; }
  else mediaMap.set(base, { url: base, firstAt: now, lastAt: now, hits: 1 });
  if (mediaMap.size > 60) { // bỏ mục cũ nhất theo lần hoạt động cuối
    const sorted = [...mediaMap.values()].sort((a, b) => a.lastAt - b.lastAt);
    for (let i = 0; i < sorted.length - 60; i++) mediaMap.delete(sorted[i].url);
  }
}
// QUAN TRỌNG: sắp theo lastAt (hoạt động gần nhất) — trên trang feed, video ĐANG PHÁT liên tục tải thêm khúc mới
// nên lastAt của nó luôn tươi nhất; video preload cho "tiếp theo" chỉ bùng 1 lần rồi nguội. Lấy theo thứ tự xuất hiện là bắt nhầm.
// Ghi lại những gì app "nhìn thấy" ở tầng mạng + luồng được chọn tải, để chẩn đoán từ xa
// bằng dữ kiện thật thay vì đoán (chỉ lưu host + đường dẫn, cắt bỏ query chữ ký).
function grabLog(entry) {
  try {
    const f = path.join(dataDir(), 'grab-debug.json');
    const arr = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : [];
    arr.push({ at: new Date().toISOString(), ...entry });
    fs.writeFileSync(f, JSON.stringify(arr.slice(-30), null, 1));
  } catch (_) {}
}
const truncUrl = (u) => { try { const x = new URL(u); return x.origin + x.pathname + (x.search ? '?…' : ''); } catch (_) { return String(u).slice(0, 80); } };
// ---------- Thu lại từ trình phát (cho nội dung bị mã hoá chống tải) ----------
// File gốc trên CDN bị xáo trộn, nhưng trình phát web giải mã và phát hình thật — nên
// app thu lại đúng hình đang phát trong webview (thời gian thực) rồi chuyển sang mp4.
let pendingRec = null;
ipcMain.handle('arm-recording', (_e, data) => {
  pendingRec = { ...data, armedAt: Date.now() };
  grabLog({ kind: 'rec-armed', title: data.title });
  return true;
});
ipcMain.on('grab-log', (_e, entry) => { if (entry && typeof entry === 'object') grabLog(entry); });

ipcMain.handle('browse-media', () => {
  const out = [...mediaMap.values()].filter((m) => Date.now() - m.lastAt < 10 * 60 * 1000).sort((a, b) => b.lastAt - a.lastAt).slice(0, 24);
  if (out.length) grabLog({ kind: 'media-seen', urls: out.map((m) => truncUrl(m.url)) });
  return out;
});
ipcMain.handle('guest-reset', async () => {
  const ses = session.fromPartition('persist:guest');
  await ses.clearStorageData(); await ses.clearCache(); mediaMap.clear();
  return true;
});

ipcMain.handle('browse-grab', async (_e, url) => {
  if (!url || !/^https?:\/\//.test(url)) throw new Error('Trang hiện tại không phải trang web hợp lệ.');
  const platform = parse.detectPlatform(url);
  // Douyin mở video từ trang chủ dạng ?modal_id=<id> — yt-dlp chỉ nhận URL chuẩn /video/<id>
  const mid = /[?&](?:modal_id|aweme_id)=(\d+)/.exec(url);
  if (platform.id === 'douyin' && mid) url = 'https://www.douyin.com/video/' + mid[1];
  const cookiesFile = await exportGuestCookies(url);
  if (platform.id === 'kuaishou') {
    const info = await ks.probe(url);
    return { kind: 'video', platform: platform.id, platformName: platform.name, url, ...info };
  }
  const info = await ytdlp.probe(url, { cookiesFile: cookiesFile || undefined, cookiesFromBrowser: cookiesFile ? undefined : (settings().cookiesFromBrowser || undefined) });
  return { kind: 'video', platform: platform.id, platformName: platform.name, url, cookiesFile: cookiesFile || undefined, ...info };
});
ipcMain.handle('enqueue-many', (_e, items) => { items.forEach((it) => enqueue(it)); return items.length; });

ipcMain.handle('job-pause', (_e, id) => { const j = queue.find((x) => x.id === id); if (j && j.proc) { j.status = 'paused'; try { j.proc.kill('SIGTERM'); } catch (_) {} } pushState(); });
ipcMain.handle('job-resume', (_e, id) => { const j = queue.find((x) => x.id === id); if (j && (j.status === 'paused' || j.status === 'error')) { j.status = 'queued'; j.error = ''; pump(); } pushState(); });
ipcMain.handle('job-remove', (_e, id) => { const i = queue.findIndex((x) => x.id === id); if (i >= 0) { const j = queue[i]; if (j.proc) try { j.proc.kill('SIGTERM'); } catch (_) {} queue.splice(i, 1); } pushState(); });

ipcMain.handle('follow-author', async (_e, { url, platform, name }) => {
  const authors = readJson('authors.json', []);
  if (!authors.some((a) => a.url === url)) {
    let entries = [];
    try { const ch = await ytdlp.probeChannel(url, 60); entries = ch.entries; } catch (_) {}
    authors.unshift({ id: 'a' + Date.now(), url, platform, name: name || url, addedAt: new Date().toISOString(), knownIds: entries.map((e) => e.id), entries });
    writeJson('authors.json', authors);
  }
  pushState(); return true;
});
ipcMain.handle('refresh-author', async (_e, id) => {
  const authors = readJson('authors.json', []);
  const a = authors.find((x) => x.id === id);
  if (!a) return { fresh: [] };
  const ch = await ytdlp.probeChannel(a.url, 60);
  const fresh = ch.entries.filter((e) => !a.knownIds.includes(e.id));
  a.entries = ch.entries; a.knownIds = ch.entries.map((e) => e.id); a.lastCheck = new Date().toISOString();
  writeJson('authors.json', authors); pushState();
  return { fresh };
});
ipcMain.handle('unfollow-author', (_e, id) => { writeJson('authors.json', readJson('authors.json', []).filter((a) => a.id !== id)); pushState(); });

ipcMain.handle('save-settings', (_e, s) => { writeJson('settings.json', { ...settings(), ...s }); pushState(); return settings(); });
ipcMain.handle('pick-dir', async () => { const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] }); return r.canceled ? null : r.filePaths[0]; });
ipcMain.handle('open-file', (_e, file) => { shell.showItemInFolder(file); });
ipcMain.handle('open-external', (_e, url) => { if (/^https:\/\//i.test(url || '')) shell.openExternal(url); });
ipcMain.handle('open-guide', () => {
  const bundled = path.join(process.resourcesPath || '', 'HUONG-DAN-CAI-DAT.html');
  const dev = path.join(__dirname, '..', '..', 'HUONG-DAN-CAI-DAT.html');
  const f = fs.existsSync(bundled) ? bundled : dev;
  if (fs.existsSync(f)) shell.openPath(f);
});
ipcMain.handle('open-download-dir', () => { fs.mkdirSync(settings().downloadDir, { recursive: true }); shell.openPath(settings().downloadDir); });
ipcMain.handle('remove-library', (_e, file) => { writeJson('library.json', readJson('library.json', []).filter((x) => x.file !== file)); pushState(); });
ipcMain.handle('clear-history', () => { writeJson('history.json', []); pushState(); });
ipcMain.handle('remove-history', (_e, idx) => { const h = readJson('history.json', []); if (idx >= 0 && idx < h.length) { h.splice(idx, 1); writeJson('history.json', h); } pushState(); });
ipcMain.handle('ensure-engine', async () => { await ytdlp.ensureYtDlp(); return true; });
ipcMain.handle('send-to-dubai', (_e, file) => {
  const dir = settings().dubaiDir;
  if (!dir) throw new Error('Chưa đặt thư mục DubAI trong Cài đặt');
  if (!fs.existsSync(file)) throw new Error('Không thấy file đã tải');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, path.basename(file));
  fs.copyFileSync(file, dest);
  return dest;
});

// ---------- Cửa sổ ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 800, minWidth: 980, minHeight: 640,
    backgroundColor: '#161616', title: 'VidHoa',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, webviewTag: true },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  ytdlp.setBinDir(path.join(app.getPath('userData'), 'bin'));
  // Bắt media ở tầng mạng cho phiên lướt khách (Douyin/XHS/Kuaishou/Bilibili trong webview)
  const guestSes = session.fromPartition('persist:guest');
  guestSes.webRequest.onCompleted({ urls: ['*://*/*'] }, (details) => noteMedia(details.url));
  // Thu lại từ trình phát (bộ Hongguo bật protectedPlayback): trang xem tự tải file .webm
  // đã thu xuống — chặn ở đây để lưu vào chỗ của app rồi chuyển sang mp4 + kiểm chứng.
  guestSes.on('will-download', (_e, item) => {
    if (!pendingRec || !item.getFilename().startsWith('vidhoa-rec')) return;
    const rec = pendingRec; pendingRec = null;
    const dir = path.join(dataDir(), 'rec'); fs.mkdirSync(dir, { recursive: true });
    const webm = path.join(dir, item.getFilename());
    item.setSavePath(webm);
    item.once('done', (_ev, state) => {
      if (state !== 'completed') { grabLog({ kind: 'rec-failed', state }); return; }
      const out = path.join(settings().downloadDir, rec.fileName);
      const proc = spawn(ytdlp.ffmpegPath(), ['-y', '-i', webm, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '128k', out], { windowsHide: true });
      proc.on('close', async (code) => {
        try { fs.unlinkSync(webm); } catch (_) {}
        if (code !== 0 || !fs.existsSync(out)) { grabLog({ kind: 'rec-convert-failed', code }); return; }
        const v = await verifyDownload(out, 25);
        const libItem = { title: rec.title, platform: 'hongguo', url: rec.pageUrl, file: out, thumbnail: rec.thumbnail || '', downloadedAt: new Date().toISOString(), seriesId: null, suspect: !v.ok, suspectChecked: true, suspectV: 2 };
        addLibrary(libItem); addHistory({ ...libItem, ok: true });
        grabLog({ kind: 'rec-done', file: out, verifyOk: v.ok });
        pushState();
      });
    });
  });
  // CDN ảnh của Bilibili (hdslb/bilivideo) chặn hotlink không có Referer — thiếu là ảnh bìa đen thui. Gắn Referer cho mọi request tới CDN này. (byteimg = CDN ảnh của Hongguo)
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['*://*.hdslb.com/*', '*://*.bilivideo.com/*', '*://*.biliimg.com/*', '*://*.byteimg.com/*'] },
    (details, cb) => { details.requestHeaders.Referer = details.url.includes('byteimg.com') ? 'https://hongguoduanju.com/' : 'https://www.bilibili.com/'; cb({ requestHeaders: details.requestHeaders }); }
  );
  fs.mkdirSync(settings().downloadDir, { recursive: true });
  createWindow();
  backfillThumbs(); // cắt ảnh bìa cho các video đã tải từ trước mà chưa có hình
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
