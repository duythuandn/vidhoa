'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, session } = require('electron');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const https = require('https');
const parse = require('./engine/parse');
const ytdlp = require('./engine/ytdlp');
const ks = require('./engine/kuaishou');
const catalog = require('./engine/catalog');
const hongguo = require('./engine/hongguo');
const xifan = require('./engine/xifan');
const hema = require('./engine/hema');
const hongguoApi = require('./engine/hongguo_api');
const bili = require('./engine/bilibili');

// ---------- Kho dữ liệu (JSON trong userData) ----------
function dataDir() { const d = app.getPath('userData'); fs.mkdirSync(d, { recursive: true }); return d; }
const jsonCache = {};
function readJson(name, fallback) {
  if (name in jsonCache) return jsonCache[name];
  let v;
  try { v = JSON.parse(fs.readFileSync(path.join(dataDir(), name), 'utf-8')); } catch (_) { v = fallback; }
  jsonCache[name] = v;
  return v;
}
function writeJson(name, v) {
  jsonCache[name] = v;
  // Ghi file tạm rồi rename: app tắt/crash giữa chừng không làm hỏng dữ liệu cũ.
  const f = path.join(dataDir(), name);
  fs.writeFileSync(f + '.tmp', JSON.stringify(v, null, 1));
  fs.renameSync(f + '.tmp', f);
}

function settings() {
  return Object.assign({ downloadDir: path.join(app.getPath('downloads'), 'VidHoa'), quality: 1080, concurrency: 2, cookiesFromBrowser: '', dubaiDir: '' }, readJson('settings.json', {}));
}

// ---------- Hàng đợi tải ----------
const queue = []; // {id,url,platform,title,thumbnail,status,percent,speed,eta,file,error,audioOnly,quality,proc}
let running = 0;
let win = null;
let quitting = false;
function pushState() { try { if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) win.webContents.send('state', snapshot()); } catch (_) {} }
// Tiến độ báo theo từng gói mạng — gộp lại tối đa ~4 lần/giây, tránh bão render
// (trước đây mỗi chunk là một lần vẽ lại toàn bộ giao diện).
let lastPushAt = 0; let pushTimer = null;
function pushStateThrottled() {
  const now = Date.now();
  const wait = 250 - (now - lastPushAt);
  if (wait <= 0) { lastPushAt = now; pushState(); return; }
  if (!pushTimer) pushTimer = setTimeout(() => { pushTimer = null; lastPushAt = Date.now(); pushState(); }, wait);
}
// % hiển thị luôn là số nguyên 0-100, chuẩn hoá tại một chỗ duy nhất.
function clampPercent(p) {
  const n = Math.round(Number(p) || 0);
  return Math.max(0, Math.min(100, n));
}
function reportProgress(job, p) {
  if (!p) return;
  if (p.percent != null) job.percent = clampPercent(p.percent);
  if (p.phase) job.phase = p.phase;
  if (p.phase === 'processing') { job.speed = ''; job.eta = ''; }
  else { if (p.speed != null) job.speed = p.speed; if (p.eta != null) job.eta = p.eta; }
  pushStateThrottled();
}
// Lưu hàng đợi xuống đĩa: tắt app giữa chừng không mất danh sách đang chờ.
// Chỉ lưu job chưa xong; khi mở lại chúng ở trạng thái tạm dừng để người dùng
// chủ động bấm tải tiếp (link ký có thể đã hết hạn — Hồng Quả tự lấy lại luồng).
function persistQueue() {
  try {
    const items = queue
      .filter((j) => ['queued', 'downloading', 'paused'].includes(j.status))
      .map(({ proc, ...rest }) => Object.fromEntries(Object.entries(rest).filter(([k]) => !k.startsWith('_'))));
    writeJson('queue.json', items);
  } catch (_) {}
}
function loadQueue() {
  const items = readJson('queue.json', []);
  if (!Array.isArray(items)) return;
  for (const it of items) {
    if (!it || !it.id || queue.some((j) => j.id === it.id)) continue;
    queue.push({ ...it, status: 'paused', percent: 0, speed: '', eta: '', phase: '', error: '', proc: null });
  }
  if (items.length) persistQueue();
}
// ---------- Cờ tạm dừng / hủy dùng chung ----------
// Mọi đường tải kiểm tra cờ sau mỗi await và trước mọi fallback: tạm dừng/hủy
// không bị "nuốt" rồi tải tiếp sau lưng người dùng.
function jobStopped(job) { return !!(job._pauseReq || job._cancelReq || quitting); }
function throwIfStopped(job) {
  if (job._cancelReq || quitting) { const e = new Error('Đã hủy'); e.jobCancelled = true; throw e; }
  if (job._pauseReq) { const e = new Error('Đã tạm dừng'); e.jobPaused = true; throw e; }
}
function killJobProc(job) {
  const proc = job.proc;
  if (!proc) return;
  // Tiến trình con thật (yt-dlp/ffmpeg): giết cả nhóm trên POSIX để không còn
  // ffmpeg cháu mồ côi; tay cầm hủy dạng {kill()} của engine thì gọi thẳng.
  if (proc.pid && process.platform !== 'win32') {
    try { process.kill(-proc.pid, 'SIGTERM'); return; } catch (_) {}
  }
  try { proc.kill('SIGTERM'); } catch (_) { try { proc.kill(); } catch (_) {} }
}
function friendlyJobError(e) {
  const raw = String((e && e.message) || e || '');
  const mapped = ytdlp.friendlyError(raw);
  if (mapped) return mapped;
  if (/^HTTP \d+$/.test(raw)) return 'Máy chủ video trả lỗi ' + raw.replace('HTTP ', '') + ' — thử lại sau.';
  if (/ffmpeg .*lỗi (null|undefined)/.test(raw)) return 'Bước xử lý video bị dừng giữa chừng — bấm tải tiếp để thử lại.';
  return raw || 'Tải thất bại — hãy thử lại.';
}
function fileUrl(p) { return 'file://' + p.split('/').map(encodeURIComponent).join('/'); }
function snapshot() {
  return { appVersion: app.getVersion(), queue: queue.map(({ proc, ...rest }) => Object.fromEntries(Object.entries(rest).filter(([k]) => !k.startsWith('_')))), library: readJson('library.json', []).map((x) => ({ ...x, thumbUrl: x.thumb ? fileUrl(x.thumb) : '' })), authors: readJson('authors.json', []), history: readJson('history.json', []), settings: settings() };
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
  if (fs.existsSync(out)) { setLibThumb(item.file, out); if (item.suspectV !== 3) checkSuspect(item.file); return; }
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
  // Nhiễu mã hoá (CENC chưa giải mã): điểm ảnh kề nhau hỗn loạn trong TỪNG khung —
  // đo độ lệch điểm kề theo hàng ngang: hình thật ~5-15, nhiễu ngẫu nhiên ~60+.
  // (Bản cũ so 2 khung cách 1 giây: phim ngắn cắt cảnh liên tục nên khung thật cũng
  // lệch mạnh -> báo nhầm file tốt, đã dính thật 29/11 với tập 6 qua kênh SDK.)
  const spatialMad = (buf) => {
    const W = 48; let d = 0; let n = 0;
    for (let i = 0; i < buf.length - 1; i++) { if ((i + 1) % W === 0) continue; d += Math.abs(buf[i] - buf[i + 1]); n++; }
    return n ? d / n : 0;
  };
  if (bufs.every((b) => spatialMad(b) > 40)) return true;
  return false;
}
function probeDurationSec(file) {
  return new Promise((res) => execFile(ytdlp.ffmpegPath(), ['-i', file], { timeout: 30000 }, (_e, _o, stderr) => {
    const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr || '');
    res(m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : 0);
  }));
}
// Chiều cao "p" của file đã tải = cạnh ngắn của khung hình (1080x1920 và 1920x1080 đều là 1080p).
function probeHeight(file) {
  return new Promise((res) => execFile(ytdlp.ffmpegPath(), ['-i', file], { timeout: 30000 }, (_e, _o, stderr) => {
    const m = /Video:.*?,\s*(\d{2,5})x(\d{2,5})/.exec(stderr || '');
    res(m ? Math.min(parseInt(m[1], 10), parseInt(m[2], 10)) : 0);
  }));
}
// Cổng kiểm chứng sau tải (trị dứt điểm vụ bắt nhầm luồng): file phải ĐỦ DÀI (chặn bản
// xem thử 10 giây của Hongguo) và HÌNH KHÔNG ĐEN/XÁM. Không đạt -> runJob tự thử luồng
// dự phòng tiếp theo thay vì giao file hỏng cho người dùng.
// Chuẩn hoá khả năng phát: file yt-dlp về có thể là AV1/VP9 + Opus trong vỏ MP4 —
// QuickTime/macOS không phát được cặp đó dù chọn định dạng đã ưu tiên H.264 (có video
// YouTube không có sẵn bản H.264 ở độ cao yêu cầu). Đo codec thật, lệch chuẩn thì
// chuyển mã bằng ffmpeg tại chỗ (chỉ chuyển luồng nào lệch), giữ nguyên file gốc nếu lỗi.
function streamCodecs(file) {
  return new Promise((res) => execFile(ytdlp.ffmpegPath(), ['-i', file], { timeout: 30000 }, (_e, _o, stderr) => {
    const s = stderr || '';
    // ffmpeg đời mới in "Stream #0:0[0x1](und): Video: av1 ..." — phải chấp cả ngoặc vuông mã luồng,
    // bản cũ thiếu nên không khớp được gì, khâu chuyển mã hóa mù (đã kiểm chứng trên file thật 29/11).
    const v = /Stream #\d+:\d+(?:\[[^\]]*\])?(?:\([^)]*\))?: Video: ([a-z0-9]+)/i.exec(s) || /: Video: ([a-z0-9]+)/i.exec(s);
    const a = /Stream #\d+:\d+(?:\[[^\]]*\])?(?:\([^)]*\))?: Audio: ([a-z0-9]+)/i.exec(s) || /: Audio: ([a-z0-9]+)/i.exec(s);
    res({ v: v ? v[1].toLowerCase() : '', a: a ? a[1].toLowerCase() : '' });
  }));
}
// Giai đoạn xử lý sau tải (giải mã/ghép/chuyển mã): status vẫn 'downloading' để
// Tạm dừng/Hủy/badge giữ nguyên hành vi, chỉ thêm phase='processing' cho giao diện
// hiện "Đang xử lý video..." kèm % thật của ffmpeg thay vì đứng yên ở "Đang tải 100%".
function setPhase(job, phase, percent) {
  job.phase = phase;
  if (percent != null) job.percent = clampPercent(percent);
  if (phase === 'processing') { job.speed = ''; job.eta = ''; }
  pushState();
}
// Đọc tiến trình ffmpeg từ stderr: Duration của file vào + time= đã xử lý -> %.
function ffmpegProgress(proc, job) {
  let durSec = 0; let lastPct = -1;
  proc.stderr.on('data', (d) => {
    const s = d.toString();
    const dm = /Duration: (\d+):(\d+):([\d.]+)/g;
    let m; while ((m = dm.exec(s))) durSec = Math.max(durSec, (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]));
    if (!durSec) return;
    const tm = /time=(\d+):(\d+):([\d.]+)/.exec(s);
    if (!tm) return;
    const t = (+tm[1]) * 3600 + (+tm[2]) * 60 + parseFloat(tm[3]);
    const pct = Math.min(99, Math.floor((t / durSec) * 100));
    if (pct !== lastPct) { lastPct = pct; job.percent = pct; pushStateThrottled(); }
  });
}
async function ensurePlayable(file, job) {
  let out = '';
  try {
    if (!file || job.audioOnly || !/\.mp4$/i.test(file)) return file;
    const { v, a } = await streamCodecs(file);
    throwIfStopped(job);
    const vBad = v && !/^(avc1|h264)$/.test(v);
    const aBad = a && !/^(aac|mp4a|mp3)$/.test(a);
    // Codec đã chuẩn: giữ nguyên, KHÔNG reset % về 0 (trước đây gọi ensurePlayable
    // lần 2 ở đường yt-dlp làm % nhảy 99 -> 0 -> 100 dù không xử lý gì thêm).
    if (!vBad && !aBad) return file;
    setPhase(job, 'processing', 0);
    out = file.replace(/\.mp4$/i, '') + '.conv.mp4';
    grabLog({ kind: 'transcode', v, a, file: path.basename(file) });
    await new Promise((resolve, reject) => {
      const args = ['-y', '-i', file, '-map', '0:v:0', '-map', '0:a:0?'];
      if (vBad) args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20'); else args.push('-c:v', 'copy');
      if (aBad) args.push('-c:a', 'aac', '-b:a', '160k'); else args.push('-c:a', 'copy');
      args.push('-movflags', '+faststart', out);
      const proc = spawn(ytdlp.ffmpegPath(), args, { windowsHide: true });
      job.proc = proc;
      ffmpegProgress(proc, job);
      proc.on('error', reject);
      proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error('ffmpeg chuyển mã lỗi ' + code))));
    });
    throwIfStopped(job);
    // Đổi tên an toàn: gốc -> .bak, bản chuyển mã -> đích, xong mới xoá .bak.
    // Rename hỏng giữa chừng vẫn khôi phục được file gốc.
    const bak = file + '.bak';
    fs.renameSync(file, bak);
    try { fs.renameSync(out, file); } catch (e) { try { fs.renameSync(bak, file); } catch (_) {} throw e; }
    try { fs.unlinkSync(bak); } catch (_) {}
    return file;
  } catch (e) {
    if (out) try { fs.unlinkSync(out); } catch (_) {}
    if (jobStopped(job)) throw e; // tạm dừng/hủy giữa lúc chuyển mã — không được báo xong
    grabLog({ kind: 'transcode-fail', err: String(e.message || e).slice(0, 140) });
    return file;
  }
}
function hasVideoStream(file) {
  return new Promise((res) => execFile(ytdlp.ffmpegPath(), ['-i', file], { timeout: 30000 }, (_e, _o, stderr) => res(/Stream #\d+:\d+.*Video:/.test(stderr || ''))));
}
async function verifyDownload(file, minDur) {
  // File chỉ có tiếng (bắt nhầm luồng audio của các trang phát hình/tiếng rời kiểu Douyin)
  // là file hỏng — cổng đo khung hình không bắt được vì chẳng có khung nào mà đo.
  if (!(await hasVideoStream(file))) return { ok: false, reason: 'file chỉ có tiếng, không có hình — bắt nhầm luồng audio' };
  if (minDur) {
    const d = await probeDurationSec(file);
    if (d && d < minDur) return { ok: false, reason: 'chỉ dài ' + Math.round(d) + ' giây — nghi bản xem thử hoặc luồng lỗi' };
  }
  if (await framesBlank(file)) return { ok: false, reason: 'hình đen/xám hoặc bị xáo trộn — luồng rác hoặc luồng mã hoá chống tải' };
  return { ok: true };
}
async function checkSuspect(file) {
  const blank = await framesBlank(file);
  updateLib(file, { suspect: blank, suspectChecked: true, suspectV: 3 });
}
function backfillThumbs() {
  for (const it of readJson('library.json', [])) {
    ensureThumb(it);
    // suspectV: bản kiểm chứng đo điểm ảnh là v3 — file nào mới đo bằng cách cũ (đo dung
    // lượng JPEG, đã trượt file rác) thì đo lại bằng cách mới khi mở app.
    if (it.thumb && it.suspectV !== 3) checkSuspect(it.file);
  }
}

// Tải 1 file theo chunk Range với 4 kết nối song song — CDN Douyin bóp tốc kết nối đơn
// của ffmpeg thảm hại (đo thật 29/11: 0,39x thời gian thực, video 5 phút tải ~12 phút).
// Trình duyệt nhanh vì nó mở nhiều kết nối; ở đây làm giống vậy. Không hỗ trợ Range
// thì lùi về tải thẳng 1 kết nối.
const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
function downloadChunked(url, dest, headers, onProgress, registerProc) {
  return new Promise((resolve, reject) => {
    let cancelled = false;
    const live = new Set();
    if (registerProc) registerProc({ kill: () => { cancelled = true; for (const r of live) { try { r.destroy(new Error('Đã tạm dừng')); } catch (_) {} } } });
    const started = Date.now();
    let doneBytes = 0; let totalBytes = 0;
    const liveCounters = new Set();
    const report = () => {
      if (!onProgress || !totalBytes) return;
      let got = doneBytes; for (const c of liveCounters) got += c.n;
      onProgress({ percent: Math.round((got / totalBytes) * 1000) / 10, speed: ((got / 1048576) / Math.max(1, (Date.now() - started) / 1000)).toFixed(1) + ' MiB/s' });
    };
    // Mở 1 response (theo redirect), gọi onResp(resp) khi có header; đếm byte trực tiếp vào counter.
    const openResp = (u, range, redirects, counter) => new Promise((res2, rej2) => {
      const req = https.get(u, { headers: { 'User-Agent': CHROME_UA, ...(headers || {}), ...(range ? { Range: range } : {}) } }, (resp) => {
        live.delete(req);
        if ([301, 302, 303, 307, 308].includes(resp.statusCode) && resp.headers.location && redirects < 4) { resp.resume(); return res2(openResp(resp.headers.location, range, redirects + 1, counter)); }
        if (counter) resp.on('data', (c) => { counter.n += c.length; report(); });
        res2(resp);
      });
      live.add(req);
      req.setTimeout(45000, () => req.destroy(new Error('Hết thời gian chờ CDN')));
      req.on('error', rej2);
    });
    const readAll = (resp) => new Promise((res2, rej2) => { const parts = []; resp.on('data', (c) => parts.push(c)); resp.on('end', () => res2(Buffer.concat(parts))); resp.on('error', rej2); });
    (async () => {
      const probe = await openResp(url, 'bytes=0-0', 0, null);
      const cr = /bytes \d+-\d+\/(\d+)/.exec(probe.headers['content-range'] || '');
      totalBytes = cr ? parseInt(cr[1], 10) : 0;
      if (probe.statusCode !== 206 || !totalBytes) {
        // CDN không cho tải theo đoạn (trả 200 nguyên file): dùng luôn response này,
        // ghi đĩa dạng stream + báo tiến độ theo từng gói — không dồn cả file vào RAM.
        if (probe.statusCode !== 200) { probe.resume(); throw new Error('HTTP ' + probe.statusCode); }
        totalBytes = parseInt(probe.headers['content-length'] || '0', 10);
        await new Promise((res2, rej2) => {
          const out = fs.createWriteStream(dest);
          probe.on('data', (c) => { doneBytes += c.length; report(); });
          probe.on('error', rej2);
          out.on('error', rej2);
          out.on('finish', () => out.close(() => res2()));
          probe.pipe(out);
        });
        if (cancelled) throw new Error('Đã tạm dừng');
        return resolve(dest);
      }
      await readAll(probe); // xả 1 byte dò
      const CH = 4 * 1024 * 1024;
      const n = Math.ceil(totalBytes / CH);
      const fd = fs.openSync(dest, 'w');
      const writeAt = (buf, pos) => new Promise((res2, rej2) => fs.write(fd, buf, 0, buf.length, pos, (e) => (e ? rej2(e) : res2())));
      let next = 0;
      const worker = async () => {
        while (next < n && !cancelled) {
          const i = next++;
          const start = i * CH; const end = Math.min(totalBytes - 1, start + CH - 1);
          let done = false;
          for (let att = 0; att < 3 && !done && !cancelled; att++) {
            const counter = { n: 0 };
            try {
              liveCounters.add(counter);
              const resp = await openResp(url, 'bytes=' + start + '-' + end, 0, counter);
              const body = await readAll(resp);
              if (resp.statusCode !== 206 || body.length !== end - start + 1) throw new Error('chunk lỗi HTTP ' + resp.statusCode);
              await writeAt(body, start);
              doneBytes += body.length; done = true; report();
            } catch (e) { if (att === 2) throw e; await new Promise((r) => setTimeout(r, 800)); }
            finally { liveCounters.delete(counter); }
          }
        }
      };
      try { await Promise.all([worker(), worker(), worker(), worker()]); }
      finally { try { fs.closeSync(fd); } catch (_) {} }
      if (cancelled) throw new Error('Đã tạm dừng');
      resolve(dest);
    })().catch(reject);
  });
}
// Ghép hình + tiếng từ 2 file LOCAL (đã tải xong) — tức thì, không qua mạng.
function muxLocalFiles(videoFile, audioFile, outPath, registerProc, job) {
  return new Promise((resolve, reject) => {
    if (job) setPhase(job, 'processing', 0);
    const proc = spawn(ytdlp.ffmpegPath(), ['-y', '-i', videoFile, '-i', audioFile, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', outPath], { windowsHide: true });
    if (registerProc) registerProc(proc);
    if (job) ffmpegProgress(proc, job);
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve(outPath) : reject(new Error('ffmpeg ghép file lỗi (mã ' + code + ')'))));
  });
}

// Tải bằng ffmpeg: luồng playlist (m3u8/mpd) nó tự ghép các đoạn; luồng track rời
// kiểu DASH của Hongguo (media-video-*/media-audio-* — file mp4 THẬT nhưng URL không
// có đuôi) thì truyền thêm audioUrl để ghép hình + tiếng thành 1 file hoàn chỉnh.
function downloadPlaylist(url, outPath, referer, registerProc, audioUrl, onProgress, decKey, ua) {
  return new Promise((resolve, reject) => {
    // -rw_timeout: CDN đứng im quá 20 giây là cắt ngay (bản cũ ffmpeg treo vô hạn ở bước
    // dò luồng thứ 2 vì thiếu Referer — job đứng 0% mãi, đã dính thật 28/11).
    // decKey: luồng mã hoá CENC (Hongguo protectedPlayback) — ffmpeg giải mã ngay khi ghép.
    // ua: User-Agent của phiên app/SDK — CDN app chỉ cấp file cho đúng UA này.
    const args = ['-y', '-rw_timeout', '20000000'];
    if (decKey) args.push('-decryption_key', decKey);
    if (ua) args.push('-user_agent', ua);
    if (referer) args.push('-headers', 'Referer: ' + referer + '\r\n');
    args.push('-i', url);
    if (audioUrl) {
      if (decKey) args.push('-decryption_key', decKey);
      if (ua) args.push('-user_agent', ua);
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
function decryptFile(file, decKey, referer, job) {
  return new Promise((resolve, reject) => {
    const tmp = file + '.dec.mp4';
    const args = ['-y', '-rw_timeout', '20000000', '-decryption_key', decKey, '-i', file, '-c', 'copy', tmp];
    if (job) setPhase(job, 'processing', 0);
    const proc = spawn(ytdlp.ffmpegPath(), args, { windowsHide: true });
    if (job) { job.proc = proc; ffmpegProgress(proc, job); }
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

// Đảm bảo có ffmpeg TRƯỚC khi bất kỳ bước ghép/giải mã nào chạy. Đường yt-dlp tự lo
// (ensureFfmpeg trong ytdlp.download) nhưng các đường tải trực tiếp (Hồng Quả giải mã
// CENC, ghép hình/tiếng rời, tải playlist...) gọi spawn(ffmpegPath()) thẳng — máy
// Windows trắng chưa có ffmpeg là chết "spawn ffmpeg ENOENT" ở bước cuối dù file đã
// tải đủ 100% (dính thật trên VPS tối 07/12/2026; Mac không bị vì có Homebrew ffmpeg).
// Gọi qua promise dùng chung để nhiều job chạy song song cũng chỉ tải ffmpeg 1 lần.
// ensureFfmpeg không ném lỗi: tải hỏng thì trả đường dẫn hệ thống như cũ.
let ffmpegReadyPromise = null;
function ensureFfmpegOnce() {
  if (!ffmpegReadyPromise) ffmpegReadyPromise = ytdlp.ensureFfmpeg((m) => grabLog({ kind: 'ffmpeg-ensure', msg: m }));
  return ffmpegReadyPromise;
}

async function runJob(job) {
  if (job._running) return; // không bao giờ chạy 2 lượt song song trên cùng job
  job._running = true;
  job._pauseReq = false; job._cancelReq = false;
  job.status = 'downloading'; job.phase = 'downloading'; job.error = ''; pushState(); persistQueue();
  const shouldStop = () => jobStopped(job);
  let file = null;
  try {
    await ensureFfmpegOnce();
    throwIfStopped(job);
    // Hồng Quả: lấy lại luồng tươi ngay lúc job bắt đầu chạy — tải cả bộ 78 tập
    // thì link ký/khoá giải mã lấy lúc xếp hàng đã hết hạn khi tới lượt.
    // Lấy lại hỏng thì dùng link đã lưu lúc xếp hàng như cũ.
    if (job.hgResolve) {
      try {
        if (job.hgResolve.fallbackVid) {
          const url = await hongguoFallbackUrl(job.hgResolve.fallbackVid);
          if (url) { job.directUrl = url; job.audioUrl = undefined; job.decKey = undefined; job.ua = undefined; }
        } else if (job.hgResolve.seriesId && job.hgResolve.epN) {
          const r = await hongguoApiResolve(job.hgResolve.seriesId, job.hgResolve.epN);
          if (r && r.url) { job.directUrl = r.url; job.audioUrl = r.audioUrl || undefined; job.decKey = r.decKey || undefined; job.ua = r.ua || undefined; }
        }
      } catch (e) { grabLog({ kind: 'hg-reresolve-fail', ep: job.hgResolve.epN || '', msg: String(e.message || e).slice(0, 140) }); }
      throwIfStopped(job);
    }
    const s = settings();
    const outDir = s.downloadDir;
    fs.mkdirSync(outDir, { recursive: true });
    const common = job.cookiesFile ? { cookiesFile: job.cookiesFile } : { cookiesFromBrowser: s.cookiesFromBrowser || undefined };
    if (job.directUrl) {
      // Link file trực tiếp (Kuaishou SSR, hoặc bắt từ trình duyệt nhúng khi yt-dlp không bóc được — vd Douyin).
      // TRỊ DỨT ĐIỂM vụ bắt nhầm luồng: thử lần lượt các luồng ứng viên (chính + dự phòng),
      // mỗi file tải xong đều qua cổng kiểm chứng (độ dài + hình không đen/xám) mới được nhận.
      // Luồng nào hỏng thì tự chuyển luồng kế; tất cả đều hỏng thì vẫn giao file đầu tiên
      // nhưng gắn cờ "nghi lỗi hình" trong thư viện, thay vì báo tải thất bại.
      const safe = (job.title || job.platform || 'video').replace(/[\\/:*?"<>|]/g, '').slice(0, 80) || 'video';
      // Luồng kênh app/SDK (có ua riêng): CDN app cấp file theo đúng UA của phiên,
      // gắn Referer web vào là bị 403 — bỏ Referer, chỉ mang UA.
      const referer = job.ua ? '' : ({ douyin: 'https://www.douyin.com/', xiaohongshu: 'https://www.xiaohongshu.com/', kuaishou: 'https://www.kuaishou.com/', bilibili: 'https://www.bilibili.com/', hongguo: 'https://hongguoduanju.com/', web: '' }[job.platform] || '');
      const outPath = path.join(outDir, safe + ' [' + job.id + '].mp4');
      // Tải vào file .part rồi mới đổi tên sang file đích: tải lại hỏng/tạm dừng
      // không phá file tốt đã có, không để file dở mang tên thật trong thư mục tải.
      const workPath = outPath + '.part.mp4';
      let cands = [job.directUrl, ...((job.altUrls || []).filter((u) => u && u !== job.directUrl))].slice(0, 4);
      // Trang phát hình/tiếng rời (Douyin): luồng hình media-video-* và luồng tiếng media-audio-*
      // phải đi CẶP — hình làm luồng chính, tiếng truyền kèm để ffmpeg ghép. Bắt tiếng làm luồng
      // chính là ra file chỉ có tiếng không hình (đã dính thật 29/11, file Douyin 7MB toàn tiếng).
      if (!job.audioUrl) {
        const vi = cands.findIndex((u) => /\/media-video-/.test(u));
        const ai = cands.findIndex((u) => /\/media-audio-/.test(u));
        if (vi >= 0 && ai >= 0) {
          job.audioUrl = cands[ai];
          const v = cands[vi];
          cands = [v, ...cands.filter((_u, i) => i !== vi && i !== ai)];
        }
      }
      let lastErr = null; let badFile = null;
      file = null;
      try {
        for (const cand of cands) {
          throwIfStopped(job);
          setPhase(job, 'downloading', 0);
          try {
            const isStream = /\.(m3u8|mpd)(\?|$)/i.test(cand) || /\/media-(video|audio)-/i.test(cand) || !!job.audioUrl;
            if (isStream) {
              const au = (job.audioUrl && (cand === cands[0] || /\/media-video-/i.test(cand))) ? job.audioUrl : undefined;
              let paired = false;
              // Cặp hình/tiếng rời KHÔNG mã hoá: tải song song theo chunk rồi ghép local —
              // nhanh gấp nhiều lần ffmpeg kéo thẳng từ CDN (nó chỉ có 1 kết nối, bị bóp tốc).
              if (au && !job.decKey) {
                const tmpV = workPath + '.vt'; const tmpA = workPath + '.at';
                try {
                  const hdrs = referer ? { Referer: referer } : {};
                  await downloadChunked(cand, tmpV, hdrs, (p) => reportProgress(job, p), (proc) => { job.proc = proc; });
                  throwIfStopped(job);
                  await downloadChunked(au, tmpA, hdrs, null, (proc) => { job.proc = proc; });
                  throwIfStopped(job);
                  await muxLocalFiles(tmpV, tmpA, workPath, (proc) => { job.proc = proc; }, job);
                  paired = true;
                } catch (e) {
                  if (jobStopped(job)) throw e;
                  grabLog({ kind: 'chunked-fallback', err: String(e.message || e).slice(0, 120) });
                } finally { try { fs.unlinkSync(tmpV); } catch (_) {} try { fs.unlinkSync(tmpA); } catch (_) {} }
              }
              if (!paired) await downloadPlaylist(cand, workPath, referer, (proc) => { job.proc = proc; }, au, (p) => reportProgress(job, p), job.decKey || undefined, job.ua || undefined);
            } else {
              await ks.downloadDirect(cand, workPath,
                (p) => reportProgress(job, p),
                (proc) => { job.proc = proc; },
                job.ua ? { 'User-Agent': job.ua } : (referer ? { Referer: referer } : undefined));
              throwIfStopped(job);
              if (job.decKey) await decryptFile(workPath, job.decKey, referer, job);
            }
            throwIfStopped(job);
            setPhase(job, 'processing', job.percent >= 100 ? 0 : job.percent);
            const v = await verifyDownload(workPath, job.minDur || 0);
            throwIfStopped(job);
            if (v.ok) {
              if (badFile) { try { fs.unlinkSync(badFile); } catch (_) {} badFile = null; }
              fs.renameSync(workPath, outPath);
              file = outPath; break;
            }
            lastErr = new Error('Luồng tải về không đạt kiểm chứng: ' + v.reason);
            if (!badFile) { badFile = workPath + '.bad'; try { fs.renameSync(workPath, badFile); } catch (_) { badFile = null; } }
            else { try { fs.unlinkSync(workPath); } catch (_) {} }
          } catch (e) {
            try { fs.unlinkSync(workPath); } catch (_) {}
            if (jobStopped(job)) throw e;
            lastErr = e;
          }
        }
        if (!file) {
          throwIfStopped(job);
          if (badFile && fs.existsSync(badFile)) {
            fs.renameSync(badFile, outPath);
            badFile = null;
            file = outPath; job.suspect = true;
          } else throw lastErr || new Error('Không tải được video từ trang này');
        }
      } catch (e) {
        // Lỗi/tạm dừng/hủy: dọn file .bad và .part, không rò rỉ nguyên một video rác.
        if (badFile) try { fs.unlinkSync(badFile); } catch (_) {}
        try { fs.unlinkSync(workPath); } catch (_) {}
        throw e;
      }
    } else if (job.platform === 'bilibili') {
      // Engine Bilibili riêng (WBI + buvid khách) là đường chính; yt-dlp chỉ là dự phòng khi engine riêng rớt.
      const dlOpts = {
        outDir, quality: job.quality || s.quality, audioOnly: job.audioOnly, shouldStop,
        onProgress: (p) => reportProgress(job, p),
        registerProc: (c) => { job.proc = c; },
        log: (m) => { job.speed = m; pushStateThrottled(); },
        onPreview: () => { job.previewOnly = true; },
      };
      try { file = await bili.download(job.url, dlOpts); }
      catch (eBili) {
        if (jobStopped(job)) throw eBili; // tạm dừng/hủy không được rơi xuống fallback tải tiếp
        try { file = await ytdlp.download(job.url, { ...dlOpts, ...common }); }
        catch (e2) { if (jobStopped(job)) throw e2; throw eBili; }
      }
    } else {
      file = await ytdlp.download(job.url, {
        outDir, quality: job.quality || s.quality, audioOnly: job.audioOnly, ...common, shouldStop,
        onProgress: (p) => reportProgress(job, p),
        registerProc: (c) => { job.proc = c; },
      });
    }
    throwIfStopped(job);
    // Chuẩn hoá codec cho MỌI đường tải (trước đây chỉ đường yt-dlp): file Hồng Quả
    // 1080p là bytevc1 — codec riêng của ByteDance, Windows Media Player và nhiều
    // trình phát phổ thông không mở được (dính thật trên VPS tối 07/12/2026: tải xong
    // mà WMP báo không phát được). ensurePlayable tự đo codec: chuẩn H.264/AAC thì
    // giữ nguyên, lệch mới chuyển mã; lỗi chuyển mã thì giữ file gốc, không mất tải.
    if (file && fs.existsSync(file)) file = await ensurePlayable(file, job);
    throwIfStopped(job);
    if (!file || !fs.existsSync(file)) throw new Error('Tải xong nhưng không tìm thấy file kết quả — hãy thử tải lại');
    // Báo chất lượng đồng bộ mọi nguồn (trước đây chỉ Hongguo báo lúc lấy luồng):
    // đo cạnh ngắn của file thật — thấp hơn mức đã chọn thì ghi chú vào hàng đợi +
    // thư viện để người dùng biết nguồn chỉ có đến vậy, không phải app tải sai.
    if (!job.audioOnly) {
      if (job.previewOnly) job.note = 'Chỉ tải được bản xem thử (~6 phút) — video Hội viên (大会员), cần tài khoản VIP mới lấy được bản đầy đủ';
      else if (job.quality) {
        try { const h = await probeHeight(file); if (h && h < job.quality) job.note = 'Chất lượng thực tế ' + h + 'p — thấp hơn mức ' + job.quality + 'p đã chọn (nguồn chỉ có đến vậy)'; } catch (_) {}
      }
    }
    throwIfStopped(job);
    job.status = 'done'; job.phase = ''; job.percent = 100; job.file = file;
    const item = { title: job.title, platform: job.platform, url: job.url, file, thumbnail: job.thumbnail || '', downloadedAt: new Date().toISOString(), seriesId: job.seriesId || null, suspect: !!job.suspect, suspectChecked: !!job.suspect, note: job.note || '' };
    addLibrary(item); addHistory({ ...item, ok: true });
  } catch (e) {
    if (job._cancelReq || quitting) {
      // Hủy: không vào Thư viện, không ghi lịch sử lỗi oan. File đích dở (nếu có
      // từ bước xử lý sau tải) bị xoá; job đã bị gỡ khỏi hàng đợi bởi handler hủy.
      if (file && job._cancelReq && !quitting) { try { fs.unlinkSync(file); } catch (_) {} }
    } else if (job._pauseReq || job.status === 'paused') {
      job.status = 'paused'; job.phase = ''; job.speed = ''; job.eta = '';
    } else {
      job.status = 'error'; job.phase = ''; job.error = friendlyJobError(e);
      grabLog({ kind: 'job-error', platform: job.platform || '', err: String(e.message || e).slice(0, 200) });
      addHistory({ title: job.title, platform: job.platform, url: job.url, ok: false, error: job.error, downloadedAt: new Date().toISOString() });
    }
  } finally {
    job.proc = null; job._running = false; running--;
    // Dọn file cookie khách khi không còn job nào cần tới nó nữa.
    if (job.cookiesFile && /guest-cookies\.txt$/.test(job.cookiesFile)
        && !queue.some((j) => j !== job && j.cookiesFile === job.cookiesFile && ['queued', 'downloading'].includes(j.status))) {
      try { fs.unlinkSync(job.cookiesFile); } catch (_) {}
    }
    if (job._resumePending && job.status === 'paused' && queue.includes(job)) {
      job._resumePending = false; job.status = 'queued'; job.error = '';
    }
    persistQueue();
    pump(); pushState();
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
  // Bấm tải cùng một tập/video 2 lần: job cũ còn trong hàng đợi thì dùng lại,
  // không tạo job trùng id/trùng file đích ghi đè nhau.
  if (data.id) {
    const existing = queue.find((j) => j.id === data.id && ['queued', 'downloading', 'paused'].includes(j.status));
    if (existing) { pushState(); return existing.id; }
    // Job cũ đã xong/lỗi: tải lại được, nhưng cấp id mới để không trùng file đích
    // với bản đã tải (file cũ chỉ bị thay khi bản mới tải + kiểm chứng xong).
    if (queue.some((j) => j.id === data.id)) data = { ...data, id: data.id + '-r' + Date.now() };
  }
  const job = { id: data.id || ('j' + Date.now() + Math.floor(Math.random() * 999)), status: 'queued', percent: 0, speed: '', eta: '', ...data };
  if (job.directUrl) grabLog({ kind: 'enqueue', platform: job.platform || '', page: truncUrl(job.url || ''), direct: truncUrl(job.directUrl), alts: (job.altUrls || []).map(truncUrl) });
  queue.unshift(job); persistQueue(); pump(); pushState();
  return job.id;
}

// ---------- IPC ----------
ipcMain.handle('catalog', async (_e, seasonType, page) => catalog.listSeries(seasonType, page || 1));
ipcMain.handle('popular', async (_e, page) => catalog.listPopular(page || 1));
ipcMain.handle('season', async (_e, seasonId) => catalog.seasonDetail(seasonId));
ipcMain.handle('hongguo-list', async () => hongguo.listHome());
ipcMain.handle('hongguo-catalog', async (_e, kind, slug, page) => kind === 'rank' ? hongguo.listRank(String(slug), page) : hongguo.listCategory(String(slug), page));
ipcMain.handle('hongguo-search', async (_e, query, page) => hongguo.searchWeb(String(query || ''), page));
ipcMain.handle('bili-search', async (_e, query) => bili.searchAll(String(query || '')));
ipcMain.handle('xifan-categories', async () => xifan.categories());
ipcMain.handle('xifan-catalog', async (_e, cat, offset) => xifan.listCategory(cat, offset || 0));
ipcMain.handle('xifan-search', async (_e, kw, page) => xifan.search(String(kw || ''), page || 1));
ipcMain.handle('xifan-series', async (_e, source, id) => xifan.seriesDetail(String(source), String(id)));
ipcMain.handle('xifan-resolve', async (_e, playUrl) => xifan.resolvePlay(String(playUrl)));
ipcMain.handle('hema-home', async () => hema.home());
ipcMain.handle('hema-browse', async (_e, typeId) => hema.browse(String(typeId)));
ipcMain.handle('hema-series', async (_e, id) => hema.seriesDetail(String(id)));
ipcMain.handle('hongguo-series', async (_e, id) => {
  const d = await hongguo.seriesDetail(id);
  // Nối danh sách tập ĐẦY ĐỦ từ kênh API app (video_detail đã lấy được trọn 78/78 tập
  // trong test 28/11) vào danh sách web (web khách chỉ lộ ~5 tập mở). Tập ngoài danh sách
  // web được đánh dấu viaApi — bấm tải sẽ đi qua kênh app (hongguo-resolve), lấy được hay
  // không do cổng phát của Hongguo quyết định trên IP người dùng, app thử thật từng tập.
  try {
    if (!hgApiReady) { hongguoApi.init({ profilePath: path.join(dataDir(), 'hongguo-device.json'), logger: (e) => grabLog(e) }); hgApiReady = true; }
    const api = await hongguoApi.getSeriesEpisodes(String(id));
    if (api && api.episodes && api.episodes.length > d.episodes.length) {
      const byN = new Map(d.episodes.map((e) => [e.n, e]));
      d.episodes = api.episodes.map((e) => {
        const web = byN.get(e.n);
        if (web) { if (!web.cover && e.cover) web.cover = e.cover; if (!web.duration && e.duration) web.duration = e.duration; return web; }
        return { n: e.n, vid: '', apiId: e.id, duration: e.duration || 0, cover: e.cover || '', title: 'Tập ' + e.n, playerUrl: 'https://hongguoduanju.com/player/' + id, viaApi: true };
      }).sort((a, b) => a.n - b.n);
      if (api.title && !d.title) d.title = api.title;
      d.total = Math.max(d.total || 0, api.episodes.length);
      d.apiEpisodes = api.episodes.length;
    }
  } catch (e) { grabLog({ kind: 'hg-api-list-fail', series: String(id), msg: e.message }); }
  return d;
});
// Kênh web chính thức dự phòng cho tập MỞ: POST fallback-play-info với mã tập web
// (v1_...) trả file MP4 360p TRỌN TẬP (đã kiểm chứng 29/11: tập 2 Ôn Dạ Triều Thấp
// 123,5 giây, h264+aac) — không cần kênh app, không cần bắt luồng. Tập ngoài vùng
// mở trả lỗi public_fallback_unavailable.
async function hongguoFallbackUrl(vid) {
  const r = await fetch('https://hongguoduanju.com/api/video/protected/fallback-play-info', {
    method: 'POST',
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36', 'Accept': 'application/json', 'Content-Type': 'application/json', 'Referer': 'https://hongguoduanju.com/' },
    body: JSON.stringify({ item_id: String(vid) }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok || !data || !data.main_url) throw new Error('Kênh web dự phòng không cấp tập này' + (data && data.error ? ' (' + data.error + ')' : ''));
  return data.main_url;
}
ipcMain.handle('hongguo-fallback', async (_e, vid) => ({ url: await hongguoFallbackUrl(vid) }));
let hgApiReady = false;
function hongguoApiResolve(seriesId, epN) {
  if (!hgApiReady) { hongguoApi.init({ profilePath: path.join(dataDir(), 'hongguo-device.json'), logger: (e) => grabLog(e) }); hgApiReady = true; }
  return hongguoApi.getEpisodeStream(String(seriesId), epN);
}
ipcMain.handle('hongguo-resolve', async (_e, seriesId, epN) => hongguoApiResolve(seriesId, epN));
ipcMain.handle('get-state', () => snapshot());

// Bilibili: engine riêng (WBI/buvid) là đường chính, yt-dlp là dự phòng — dùng chung cho mọi điểm kéo kênh/video.
async function enrichBiliEntries(ch) {
  // Đường dự phòng (yt-dlp phẳng) hay trả tập chỉ có mã BV, không tên/không ảnh bìa —
  // bổ sung tên + ảnh + thời lượng bằng API view (nhẹ, chạy 5 luồng) cho các tập thiếu.
  const need = (ch.entries || []).filter((e) => !e.thumbnail || !e.title || e.title === e.id).slice(0, 120);
  for (let i = 0; i < need.length; i += 5) {
    await Promise.all(need.slice(i, i + 5).map(async (e) => {
      try { const v = await bili.probe(e.url); if (v.title) e.title = v.title; if (v.thumbnail) e.thumbnail = v.thumbnail; if (v.duration) e.duration = v.duration; if (v.uploader) e.uploader = v.uploader; } catch (_) {}
    }));
  }
  if ((!ch.channelTitle || ch.channelTitle === 'Bộ sưu tập') && ch.entries[0] && ch.entries[0].uploader) ch.channelTitle = ch.entries[0].uploader;
  return ch;
}
async function probeChannelSmart(url, limit = 60) {
  if (parse.detectPlatform(url).id === 'bilibili') {
    let ch = null;
    try { ch = await bili.probeChannel(url, limit); }
    catch (eBili) { try { ch = await ytdlp.probeChannel(url, limit); } catch (_) { throw eBili; } }
    return enrichBiliEntries(ch);
  }
  return ytdlp.probeChannel(url, limit);
}
// Douyin: yt-dlp bị chặn ở dấu vân tay request nên mở trang video trong cửa sổ khách ẨN
// (cùng phiên persist:guest với Lướt web), chờ trang tự phát rồi bắt luồng ở tầng mạng +
// src của thẻ video — trả về link file trực tiếp để tải ngay tại Trang chủ, khỏi nhảy qua Lướt web.
async function probeDouyinHidden(url) {
  const startedAt = Date.now();
  const w = new BrowserWindow({ show: false, width: 900, height: 640, webPreferences: { partition: 'persist:guest', backgroundThrottling: false } });
  try { w.webContents.setAudioMuted(true); } catch (_) {}
  let cap = { src: '', poster: '', title: '' };
  try {
    await w.loadURL(url).catch(() => {});
    for (let i = 0; i < 14; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        const c = await w.webContents.executeJavaScript(`(() => {
          const vids = [...document.querySelectorAll('video')];
          const playing = vids.find((v) => !v.paused && v.currentTime > 0) || vids[0];
          const og = document.querySelector('meta[property="og:title"]');
          const ogi = document.querySelector('meta[property="og:image"]');
          const desc = document.querySelector('[data-e2e="video-desc"]');
          return { src: (playing && playing.currentSrc) || '', poster: (playing && playing.poster) || (ogi && ogi.content) || '', title: (og && og.content) || (desc && desc.innerText) || document.title || '' };
        })()`);
        if (c) { cap = { src: c.src || cap.src, poster: c.poster || cap.poster, title: c.title || cap.title }; }
      } catch (_) {}
      if (cap.src && /^https?:/.test(cap.src)) break;
      // Luồng ở tầng mạng cũng tính là bắt được — nhưng chờ thêm 1 vòng cho tiêu đề/ảnh bìa kịp có
      const net = [...mediaMap.values()].filter((m) => m.lastAt >= startedAt && /douyinvod|video\/tos/i.test(m.url));
      if (net.length && i >= 3) break;
    }
  } finally { try { w.destroy(); } catch (_) {} }
  const since = [...mediaMap.values()].filter((m) => m.lastAt >= startedAt);
  const byRecency = (arr) => arr.sort((a, b) => b.lastAt - a.lastAt).map((m) => m.url);
  const vUrls = byRecency(since.filter((m) => /\/media-video-/.test(m.url)));
  const aUrls = byRecency(since.filter((m) => /\/media-audio-/.test(m.url)));
  const prog = byRecency(since.filter((m) => /douyinvod|video\/tos/i.test(m.url) && !/\/media-(video|audio)-/.test(m.url)));
  // Douyin phát hình/tiếng rời: ưu tiên cặp media-video + media-audio (runJob tự ghép);
  // không có track rời mới dùng luồng nguyên (progressive) hoặc src của thẻ video.
  let direct = ''; let audioUrl; let alts = [];
  if (vUrls.length) { direct = vUrls[0]; audioUrl = aUrls[0]; alts = [...vUrls.slice(1), ...prog]; }
  else if (cap.src && /^https?:/.test(cap.src)) { direct = cap.src; alts = prog; }
  else { direct = prog[0]; alts = prog.slice(1); }
  if (!direct) return null;
  grabLog({ kind: 'douyin-hidden-probe', url: truncUrl(url), direct: truncUrl(direct), audio: audioUrl ? truncUrl(audioUrl) : '', alts: alts.length });
  return { title: (cap.title || 'Video Douyin').slice(0, 100), uploader: '', duration: 0, thumbnail: cap.poster || '', heights: [], directUrl: direct, altUrls: [...new Set(alts)].slice(0, 3), audioUrl };
}

async function probeVideoSmart(url, extra = {}) {
  if (parse.detectPlatform(url).id === 'bilibili' && bili.parseBvid(url)) {
    try { return await bili.probe(url, { vipCheck: true }); }
    catch (eBili) { try { return await ytdlp.probe(url, extra); } catch (_) { throw eBili; } }
  }
  return ytdlp.probe(url, extra);
}

ipcMain.handle('probe-link', async (_e, text) => {
  const urls = parse.extractUrls(text);
  if (!urls.length) throw new Error('Không thấy link nào trong nội dung đã dán.');
  let url = urls[0];
  const platform = parse.detectPlatform(url);
  // Douyin: link copy từ trang chủ/trang tuyển chọn có dạng ?modal_id=<id> — yt-dlp không nhận,
  // phải đổi về URL chuẩn /video/<id> (trước đây chỉ có ở đường Lướt web, đường dán link bị sót).
  const mid = /[?&](?:modal_id|aweme_id)=(\d+)/.exec(url);
  if (platform.id === 'douyin' && mid) url = 'https://www.douyin.com/video/' + mid[1];
  if (parse.isChannelUrl(url) || platform.id === 'bilibili' && /space\.bilibili/.test(url)) {
    const ch = await probeChannelSmart(url, 1000);
    return { kind: 'channel', platform: platform.id, platformName: platform.name, url, ...ch };
  }
  if (platform.id === 'kuaishou') {
    const info = await ks.probe(url);
    return { kind: 'video', platform: platform.id, platformName: platform.name, url, ...info };
  }
  // Douyin dán link: kèm cookie khách của phiên lướt (nếu có) như đường Lướt web — thiếu nó yt-dlp hay bị chặn.
  let cookiesFile;
  if (platform.id === 'douyin') { try { cookiesFile = await exportGuestCookies(url); } catch (_) {} }
  let info;
  try {
    info = await probeVideoSmart(url, { cookiesFile: cookiesFile || undefined, cookiesFromBrowser: cookiesFile ? undefined : (settings().cookiesFromBrowser || undefined) });
  } catch (e) {
    // yt-dlp gãy (chặn dấu vân tay) → bắt luồng bằng cửa sổ khách ẩn, tải ngay tại Trang chủ.
    if (platform.id === 'douyin') { const h = await probeDouyinHidden(url).catch(() => null); if (h) return { kind: 'video', platform: platform.id, platformName: platform.name, url, ...h }; }
    throw e;
  }
  if (info.isPlaylist) { const ch = await probeChannelSmart(url, 1000); return { kind: 'channel', platform: platform.id, platformName: platform.name, url, ...ch }; }
  return { kind: 'video', platform: platform.id, platformName: platform.name, url, cookiesFile: cookiesFile || undefined, ...info };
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
  const info = await probeVideoSmart(url, { cookiesFile: cookiesFile || undefined, cookiesFromBrowser: cookiesFile ? undefined : (settings().cookiesFromBrowser || undefined) });
  return { kind: 'video', platform: platform.id, platformName: platform.name, url, cookiesFile: cookiesFile || undefined, ...info };
});
ipcMain.handle('enqueue-many', (_e, items) => { items.forEach((it) => enqueue(it)); return items.length; });

ipcMain.handle('job-pause', (_e, id) => {
  const j = queue.find((x) => x.id === id);
  if (j && (j.status === 'downloading' || j.status === 'queued')) {
    // Đặt cờ TRƯỚC khi giết tiến trình: mọi await/fallback sau đó đều thấy cờ
    // và dừng hẳn, kể cả pha chưa có proc (probe, verify, đo codec).
    j._pauseReq = true; j.status = 'paused'; j.phase = ''; j.speed = ''; j.eta = '';
    killJobProc(j);
  }
  persistQueue(); pushState();
});
ipcMain.handle('job-resume', (_e, id) => {
  const j = queue.find((x) => x.id === id);
  if (j && (j.status === 'paused' || j.status === 'error')) {
    if (j._running) {
      // Lượt cũ chưa kết thúc hẳn (đang dọn dẹp sau tạm dừng): xếp hàng chạy lại
      // ngay khi lượt cũ xong, không chạy 2 runJob song song trên cùng job.
      j._resumePending = true;
    } else {
      j._pauseReq = false; j._cancelReq = false;
      j.status = 'queued'; j.error = ''; pump();
    }
  }
  persistQueue(); pushState();
});
ipcMain.handle('job-remove', (_e, id) => {
  const i = queue.findIndex((x) => x.id === id);
  if (i >= 0) {
    const j = queue[i];
    j._cancelReq = true; j._resumePending = false;
    killJobProc(j);
    queue.splice(i, 1);
  }
  persistQueue(); pushState();
});

ipcMain.handle('follow-author', async (_e, { url, platform, name }) => {
  const authors = readJson('authors.json', []);
  if (!authors.some((a) => a.url === url)) {
    let entries = [];
    try { const ch = await probeChannelSmart(url, 1000); entries = ch.entries; } catch (_) {}
    authors.unshift({ id: 'a' + Date.now(), url, platform, name: name || url, addedAt: new Date().toISOString(), knownIds: entries.map((e) => e.id), entries });
    writeJson('authors.json', authors);
  }
  pushState(); return true;
});
ipcMain.handle('refresh-author', async (_e, id) => {
  const authors = readJson('authors.json', []);
  const a = authors.find((x) => x.id === id);
  if (!a) return { fresh: [] };
  const ch = await probeChannelSmart(a.url, 60);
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
ipcMain.handle('clear-library', () => { writeJson('library.json', []); pushState(); });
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

// ---------- Cập nhật ----------
// Windows: electron-updater tự tải bản mới + cài đè khi khởi động lại (bản đóng gói
// kèm app-update.yml trỏ về GitHub Releases của repo). Mac: app chưa ký Apple nên
// KHÔNG tự cài đè được — chỉ kiểm tra qua GitHub API rồi báo người dùng mở trang tải.
const RELEASES_LATEST_API = 'https://api.github.com/repos/duythuandn/vidhoa/releases/latest';
const RELEASES_PAGE = 'https://github.com/duythuandn/vidhoa/releases/latest';
let updState = { phase: 'idle', version: '', percent: 0 };
function pushUpdate() { try { if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) win.webContents.send('update-status', updState); } catch (_) {} }
function setUpd(patch) { updState = { ...updState, ...patch }; pushUpdate(); }
function cmpVer(a, b) { const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0); const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0); for (let i = 0; i < 3; i++) { if (pa[i] !== pb[i]) return pa[i] - pb[i]; } return 0; }
let autoUpdater = null;
if (process.platform === 'win32') {
  try {
    autoUpdater = require('electron-updater').autoUpdater;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.on('update-available', (info) => setUpd({ phase: 'available', version: (info && info.version) || '' }));
    autoUpdater.on('update-not-available', () => setUpd({ phase: 'none', version: '' }));
    autoUpdater.on('download-progress', (p) => setUpd({ phase: 'downloading', percent: Math.round((p && p.percent) || 0) }));
    autoUpdater.on('update-downloaded', (info) => setUpd({ phase: 'downloaded', version: (info && info.version) || updState.version }));
    autoUpdater.on('error', (e) => { grabLog({ kind: 'update-error', msg: e && e.message ? e.message : String(e) }); setUpd({ phase: 'error' }); });
  } catch (e) { autoUpdater = null; }
}
async function checkUpdate() {
  if (!app.isPackaged) { setUpd({ phase: 'none' }); return updState; }
  if (process.platform === 'darwin') {
    try {
      const r = await fetch(RELEASES_LATEST_API, { headers: { 'User-Agent': 'VidHoa' }, signal: AbortSignal.timeout(15000) });
      const j = await r.json().catch(() => null);
      const latest = j && j.tag_name ? String(j.tag_name).replace(/^v/, '') : '';
      if (latest && cmpVer(latest, app.getVersion()) > 0) setUpd({ phase: 'available', version: latest });
      else setUpd({ phase: 'none', version: '' });
    } catch (e) { grabLog({ kind: 'update-error', msg: e.message }); setUpd({ phase: 'error' }); }
    return updState;
  }
  if (autoUpdater) {
    setUpd({ phase: 'checking' });
    try { await autoUpdater.checkForUpdates(); } catch (e) { grabLog({ kind: 'update-error', msg: e && e.message ? e.message : String(e) }); setUpd({ phase: 'error' }); }
  } else setUpd({ phase: 'none' });
  return updState;
}
ipcMain.handle('update-check', () => checkUpdate());
ipcMain.handle('update-download', async () => {
  if (process.platform === 'darwin') { shell.openExternal(RELEASES_PAGE); return true; }
  if (autoUpdater) {
    setUpd({ phase: 'downloading', percent: 0 });
    try { await autoUpdater.downloadUpdate(); } catch (e) { grabLog({ kind: 'update-error', msg: e && e.message ? e.message : String(e) }); setUpd({ phase: 'error' }); }
  }
  return true;
});
ipcMain.handle('update-install', () => { if (autoUpdater && updState.phase === 'downloaded') autoUpdater.quitAndInstall(); return true; });

// ---------- Cửa sổ ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 800, minWidth: 980, minHeight: 640,
    backgroundColor: '#161616', title: 'VidHoa',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: true },
  });
  // Webview khách: ép sandbox, tắt Node, không preload — trang ngoài không chạm
  // được vào máy dù renderer có khai thuộc tính gì đi nữa.
  win.webContents.on('will-attach-webview', (_e, webPreferences) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.on('closed', () => { win = null; });
}

app.whenReady().then(() => {
  ytdlp.setBinDir(path.join(app.getPath('userData'), 'bin'));
  // Bắt media ở tầng mạng cho phiên lướt khách (Douyin/XHS/Kuaishou/Bilibili trong webview)
  const guestSes = session.fromPartition('persist:guest');
  // Trang khách (Douyin/Bilibili/bất kỳ trang nào gõ vào thanh địa chỉ) xin
  // camera/mic/vị trí/thông báo: từ chối mặc định, chỉ cho toàn màn hình.
  guestSes.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'fullscreen'));
  guestSes.setPermissionCheckHandler((_wc, permission) => permission === 'fullscreen');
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
        const libItem = { title: rec.title, platform: 'hongguo', url: rec.pageUrl, file: out, thumbnail: rec.thumbnail || '', downloadedAt: new Date().toISOString(), seriesId: null, suspect: !v.ok, suspectChecked: true, suspectV: 3 };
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
  loadQueue(); // hàng đợi dở từ lần mở trước, ở trạng thái tạm dừng
  createWindow();
  setTimeout(() => { checkUpdate(); }, 8000); // tự kiểm tra bản mới sau khi app mở ổn định
  // Kiểm tra lại mỗi 6 giờ khi app còn mở: trước đây chỉ kiểm tra đúng 1 lần lúc mở app,
  // ai treo app từ trước giờ phát hành thì không bao giờ thấy báo bản mới (phải tự vào Cài đặt bấm kiểm tra).
  setInterval(() => { if (updState.phase !== 'downloading' && updState.phase !== 'downloaded') checkUpdate(); }, 6 * 60 * 60 * 1000);
  backfillThumbs(); // cắt ảnh bìa cho các video đã tải từ trước mà chưa có hình
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
// Đóng app: giết mọi tiến trình tải/xử lý đang chạy, không để ffmpeg/yt-dlp mồ côi
// ghi file tiếp sau lưng. Hàng đợi đã lưu đĩa, mở lại app bấm tải tiếp là được.
app.on('before-quit', () => {
  quitting = true;
  for (const j of queue) { j._cancelReq = true; killJobProc(j); }
  persistQueue();
});
