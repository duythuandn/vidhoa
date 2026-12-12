'use strict';
// Engine yt-dlp: tự tải binary khi thiếu, probe, tải có tiến độ, kéo playlist/kênh
const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

let binDir = process.env.VIDHOA_BIN_DIR || path.join(__dirname, '..', '..', '..', '.bin');
function setBinDir(d) { binDir = d; }
function binName() { return process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'; }
function ffmpegName() { return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'; }
function binPath() { return path.join(binDir, binName()); }
function ffmpegPath() {
  const p = path.join(binDir, ffmpegName());
  if (fs.existsSync(p)) return p;
  // Máy Mac chạy app từ Finder/Terminal có PATH khác nhau — dò đường dẫn tuyệt đối của Homebrew trước khi trông vào PATH
  if (process.platform === 'darwin') {
    for (const c of ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg']) if (fs.existsSync(c)) return c;
  }
  return 'ffmpeg';
}

// Tự tải ffmpeg (công cụ ghép hình+tiếng) về binDir khi máy chưa có — thiếu nó yt-dlp tải xong 2 luồng riêng mà không ghép được, báo lỗi khó hiểu "[Errno 2] No such file or directory: '<file>.mp4'"
const verifiedBins = new Set();
function verifyBinary(p, args) {
  if (verifiedBins.has(p)) return Promise.resolve(true);
  return new Promise((resolve) => {
    execFile(p, args, { timeout: 20000, windowsHide: true }, (err, stdout, stderr) => {
      const ok = !err && /ffmpeg version|yt-dlp|\d{4}\.\d{2}\.\d{2}/i.test(String(stdout || '') + String(stderr || ''));
      if (ok) verifiedBins.add(p);
      resolve(ok);
    });
  });
}
function binLooksAlive(p, minBytes) {
  try { return fs.statSync(p).size >= minBytes; } catch (_) { return false; }
}
async function ensureFfmpeg(log) {
  const p = path.join(binDir, ffmpegName());
  if (binLooksAlive(p, 1024 * 1024)) {
    if (await verifyBinary(p, ['-version'])) return p;
    // Binary có sẵn nhưng hỏng (tải dở lần trước) — xoá để tải lại thay vì kẹt mãi.
    verifiedBins.delete(p);
    try { fs.unlinkSync(p); } catch (_) {}
  } else if (fs.existsSync(p)) { try { fs.unlinkSync(p); } catch (_) {} }
  const sys = ffmpegPath();
  if (sys !== 'ffmpeg' && sys !== p) return sys; // máy đã có ffmpeg (Homebrew) — dùng luôn, khỏi tải
  try {
    fs.mkdirSync(binDir, { recursive: true });
    if (process.platform === 'darwin') {
      const zip = path.join(binDir, 'ffmpeg.zip');
      if (log) log('Đang tải công cụ ghép video (ffmpeg) lần đầu...');
      try {
        await downloadFile('https://evermeet.cx/ffmpeg/getrelease/zip', zip);
        await new Promise((res, rej) => {
          const c = spawn('/usr/bin/unzip', ['-o', zip, 'ffmpeg', '-d', binDir]);
          c.on('close', (code) => (code === 0 ? res() : rej(new Error('Giải nén ffmpeg lỗi ' + code))));
          c.on('error', rej);
        });
      } finally { try { fs.unlinkSync(zip); } catch (_) {} }
      fs.chmodSync(p, 0o755);
      if (await verifyBinary(p, ['-version'])) return p;
      try { fs.unlinkSync(p); } catch (_) {}
      return 'ffmpeg';
    }
    if (process.platform === 'win32') {
      const zip = path.join(binDir, 'ffmpeg.zip');
      if (log) log('Đang tải công cụ ghép video (ffmpeg) lần đầu...');
      const before = new Set(fs.readdirSync(binDir));
      try {
        await downloadFile('https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip', zip);
        await new Promise((res, rej) => {
          const c = spawn('tar', ['-xf', zip, '-C', binDir], { windowsHide: true });
          c.on('close', (code) => (code === 0 ? res() : rej(new Error('Giải nén ffmpeg lỗi ' + code))));
          c.on('error', rej);
        });
        // gyan zip giải ra thư mục con ffmpeg-*-essentials_build/bin/ffmpeg.exe
        const stack = [binDir];
        while (stack.length) {
          const d = stack.pop();
          for (const n of fs.readdirSync(d)) {
            const fp = path.join(d, n);
            if (n === 'ffmpeg.exe' && fp !== p) { fs.copyFileSync(fp, p); stack.length = 0; break; }
            try { if (fs.statSync(fp).isDirectory()) stack.push(fp); } catch (_) {}
          }
        }
      } finally {
        try { fs.unlinkSync(zip); } catch (_) {}
        // Dọn thư mục giải nén trung gian, chỉ giữ ffmpeg.exe ở gốc bin
        for (const n of fs.readdirSync(binDir)) {
          if (before.has(n) || n === ffmpegName()) continue;
          try { fs.rmSync(path.join(binDir, n), { recursive: true, force: true }); } catch (_) {}
        }
      }
      if (binLooksAlive(p, 1024 * 1024) && await verifyBinary(p, ['-version'])) return p;
      try { fs.unlinkSync(p); } catch (_) {}
      return 'ffmpeg';
    }
  } catch { /* rơi xuống dùng ffmpeg hệ thống nếu có */ }
  return ffmpegPath();
}

// Tải file có timeout chống treo, ghi vào file .part rồi mới rename — tải dở
// không bao giờ bị coi là binary hoàn chỉnh ở lần chạy sau.
function downloadFile(url, dest, redirects = 5) {
  return new Promise((resolve, reject) => {
    const part = dest + '.part';
    const req = https.get(url, { headers: { 'User-Agent': 'VidHoa' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && redirects > 0 && res.headers.location) {
        res.resume();
        return resolve(downloadFile(new URL(res.headers.location, url).toString(), dest, redirects - 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const total = parseInt(res.headers['content-length'] || '0', 10);
      let got = 0;
      const out = fs.createWriteStream(part);
      const fail = (e) => { try { out.destroy(); } catch (_) {} try { fs.unlinkSync(part); } catch (_) {} reject(e); };
      res.on('data', (c) => { got += c.length; });
      res.on('error', fail);
      out.on('error', fail);
      out.on('finish', () => out.close(() => {
        if (total && got !== total) return fail(new Error('Tải chưa đủ dữ liệu (' + got + '/' + total + ' byte) — kiểm tra mạng rồi thử lại'));
        try { fs.renameSync(part, dest); resolve(dest); } catch (e) { fail(e); }
      }));
      res.pipe(out);
    });
    req.setTimeout(60000, () => req.destroy(new Error('Hết thời gian chờ khi tải công cụ — kiểm tra mạng rồi thử lại')));
    req.on('error', (e) => { try { fs.unlinkSync(part); } catch (_) {} reject(e); });
  });
}
function sha256File(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const rs = fs.createReadStream(p);
    rs.on('data', (c) => h.update(c));
    rs.on('end', () => resolve(h.digest('hex')));
    rs.on('error', reject);
  });
}

async function ensureYtDlp(log) {
  const p = binPath();
  if (binLooksAlive(p, 1024 * 1024) && await verifyBinary(p, ['--version'])) return p;
  if (fs.existsSync(p)) { verifiedBins.delete(p); try { fs.unlinkSync(p); } catch (_) {} }
  fs.mkdirSync(binDir, { recursive: true });
  const asset = process.platform === 'win32' ? 'yt-dlp.exe' : (process.platform === 'darwin' ? 'yt-dlp_macos' : 'yt-dlp');
  const base = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';
  if (log) log('Đang tải engine yt-dlp lần đầu...');
  await downloadFile(base + asset, p);
  // Đối chiếu SHA-256 với file SHA2-256SUMS của chính release đó (nếu lấy được).
  // Lệch checksum = file hỏng/bị thay — xoá và báo lỗi thay vì chạy bừa.
  try {
    const sumsPath = path.join(binDir, 'yt-dlp-SHA2-256SUMS');
    await downloadFile(base + 'SHA2-256SUMS', sumsPath);
    const line = fs.readFileSync(sumsPath, 'utf8').split('\n').find((l) => l.trim().endsWith(asset));
    try { fs.unlinkSync(sumsPath); } catch (_) {}
    if (line) {
      const want = line.trim().split(/\s+/)[0].toLowerCase();
      const got = await sha256File(p);
      if (want && got !== want) { try { fs.unlinkSync(p); } catch (_) {} throw new Error('File engine tải về không khớp mã kiểm tra của nhà phát hành — hãy thử lại'); }
    }
  } catch (e) {
    if (/không khớp mã kiểm tra/.test(e.message || '')) throw e;
    // Không lấy được file checksum (mạng chập) thì vẫn kiểm chứng bằng cách chạy thử bên dưới.
  }
  if (process.platform !== 'win32') fs.chmodSync(p, 0o755);
  if (!binLooksAlive(p, 1024 * 1024) || !await verifyBinary(p, ['--version'])) {
    try { fs.unlinkSync(p); } catch (_) {}
    throw new Error('Tải engine yt-dlp chưa thành công — kiểm tra mạng rồi thử lại');
  }
  return p;
}

function run(args, opts = {}) {
  return new Promise(async (resolve, reject) => {
    let exe;
    try { exe = await ensureYtDlp(opts.log); } catch (e) { return reject(e); }
    if (opts.shouldStop && opts.shouldStop()) return reject(new Error('Đã tạm dừng'));
    // detached trên POSIX: yt-dlp nằm trong nhóm tiến trình riêng, tạm dừng/hủy
    // giết được cả ffmpeg cháu đang ghép file (trước đây ffmpeg mồ côi vẫn ghi file).
    const child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; if (opts.onStdout) opts.onStdout(d.toString(), child); });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (opts.onSpawn) opts.onSpawn(child);
      if (code === 0 || opts.allowFail) resolve({ out, err, code, child });
      else { const e = new Error(friendlyError(err) || ('yt-dlp lỗi ' + code)); e.rawErr = err; reject(e); }
    });
    if (opts.onSpawn) opts.onSpawn(child);
  });
}

function friendlyError(err) {
  const s = String(err || '');
  if (/Fresh cookies/i.test(s)) return 'Nền tảng này chặn cách bóc link trực tiếp. Với Douyin: mở mục Lướt web, mở video trong đó rồi bấm "⬇ Tải video ở trang này" — app bắt luồng qua trình duyệt khách thật nên qua được.';
  if (/Unsupported URL/i.test(s)) return 'Link này yt-dlp không hỗ trợ trực tiếp.';
  if (/No space left|ENOSPC|disk full/i.test(s)) return 'Ổ đĩa đã đầy — giải phóng bớt dung lượng hoặc đổi thư mục tải trong Cài đặt rồi thử lại.';
  if (/EACCES|EPERM|Permission denied/i.test(s)) return 'Không có quyền ghi vào thư mục tải — chọn thư mục khác trong Cài đặt rồi thử lại.';
  if (/EBUSY|being used by another process|resource busy/i.test(s)) return 'File đang bị chương trình khác mở — đóng trình phát/file đó rồi thử lại.';
  if (/ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|timed out|network|fetch failed|socket hang up/i.test(s)) return 'Mất kết nối mạng giữa chừng — kiểm tra mạng rồi bấm tải tiếp.';
  if (/HTTP Error 403|HTTP 403/i.test(s)) return 'Máy chủ video từ chối (403) — link tải có thể đã hết hạn, thử lại sau hoặc chọn chất lượng thấp hơn.';
  if (/HTTP Error 404|HTTP 404/i.test(s)) return 'Không tìm thấy video (404) — video có thể đã bị xoá hoặc link không còn đúng.';
  if (/HTTP Error 429|HTTP 429|Too Many Requests/i.test(s)) return 'Máy chủ đang giới hạn tốc độ (429) — chờ vài phút rồi thử lại, đừng bấm tải dồn dập.';
  if (/HTTP Error 5\d\d|HTTP 5\d\d/i.test(s)) return 'Máy chủ video đang lỗi — chờ một lúc rồi thử lại.';
  if (/No video formats/i.test(s)) return 'Không tìm thấy video (có thể là bài ảnh, hoặc link thiếu mã chia sẻ).';
  if (/VIP|大会员|premium only|paywall/i.test(s)) return 'Tập này là nội dung Hội viên của Bilibili — cần tài khoản Premium mới tải được. Các tập không có nhãn Hội viên vẫn tải bình thường.';
  if (/spawn .*ENOENT|Errno 2/i.test(s)) return 'Thiếu công cụ hỗ trợ (ffmpeg/yt-dlp) trên máy — kiểm tra mạng, mở lại app để app tự tải rồi thử lại.';
  if (/ffmpeg/i.test(s)) return 'Bước ghép/xử lý video bằng ffmpeg bị lỗi — bấm tải tiếp để thử lại; nếu vẫn lỗi, chọn chất lượng thấp hơn.';
  const line = s.split('\n').filter((l) => l.startsWith('ERROR')).pop();
  if (line) {
    const clean = line.replace(/^ERROR:\s*\[[^\]]*\]\s*[^:]*:\s*/, '').trim();
    // Chỉ hiện dòng lỗi gốc khi nó ngắn và không phải mã kỹ thuật khó hiểu.
    if (clean && clean.length <= 160 && !/Traceback|File "|line \d+/i.test(clean)) return clean;
  }
  return '';
}

const COMMON = ['--no-warnings', '--no-playlist', '--socket-timeout', '30', '--retries', '3'];

// Nhận diện link YouTube để áp dụng chuỗi tổ hợp thử (cookie → không cookie → client TV/iOS).
function ytStrategies(url) {
  return /youtube\.com|youtu\.be/i.test(url || '');
}
async function probe(url, extra = {}) {
  const build = (useBrowserCookies, extraArgs) => {
    const a = [...COMMON, '--dump-single-json', '--skip-download'];
    if (extra.cookiesFile) a.push('--cookies', extra.cookiesFile);
    else if (useBrowserCookies && extra.cookiesFromBrowser) a.push('--cookies-from-browser', extra.cookiesFromBrowser);
    if (extraArgs) a.push(...extraArgs);
    a.push(url);
    return a;
  };
  let out;
  try { ({ out } = await run(build(true, null))); }
  catch (e) {
    // YouTube: thử thêm không cookie, rồi giả lập client TV/iOS (hay qua được chốt chặn bot).
    // Nền tảng khác: lỗi cookie (macOS chặn Keychain) thì thử lại không cookie là đủ.
    const combos = ytStrategies(url) && !extra.cookiesFile
      ? [[false, null], [false, ['--extractor-args', 'youtube:player_client=tv,ios,web_safari']]]
      : (extra.cookiesFromBrowser && /cookie/i.test(e.rawErr || e.message || '') ? [[false, null]] : []);
    let lastErr = e; let done = false;
    for (const [bc, ex] of combos) {
      try { ({ out } = await run(build(bc, ex))); done = true; break; } catch (e2) { lastErr = e2; }
    }
    if (!done) throw lastErr;
  }
  const d = JSON.parse(out);
  const heights = [...new Set((d.formats || []).map((f) => f.height).filter(Boolean))].sort((a, b) => a - b);
  return {
    id: d.id, title: d.title || '(không tiêu đề)', uploader: d.uploader || d.channel || '',
    uploaderId: d.uploader_id || '', duration: d.duration || 0, thumbnail: d.thumbnail || '',
    webpageUrl: d.webpage_url || url, heights,
    isPlaylist: d._type === 'playlist',
    vipOnly: d.availability === 'premium_only' || !!d.is_preview,
  };
}

async function probeChannel(url, limit = 60) {
  const args = ['--no-warnings', '--flat-playlist', '--dump-single-json', '--playlist-end', String(limit), url];
  let out;
  try {
    ({ out } = await run(args));
  } catch (e) {
    // Bilibili hay chặn 412 khi gọi dồn dập — chờ 6 giây thử lại 1 lần
    if (/412|blocked/i.test(e.message)) { await new Promise((r) => setTimeout(r, 6000)); ({ out } = await run(args)); }
    else throw e;
  }
  const d = JSON.parse(out);
  const entries = (d.entries || []).map((e) => ({
    id: e.id, title: e.title || e.id, url: e.url || e.webpage_url,
    duration: e.duration || 0, thumbnail: (e.thumbnails && e.thumbnails[0] && e.thumbnails[0].url) || e.thumbnail || '',
  }));
  return { channelId: d.id, channelTitle: d.title || d.uploader || '', entries };
}

// Tải 1 video. onProgress({percent, speed, eta, filename}) ; trả về đường dẫn file cuối.
async function download(url, opts) {
  const { outDir, quality = 1080, audioOnly = false, cookiesFile, cookiesFromBrowser, onProgress, registerProc, shouldStop } = opts;
  fs.mkdirSync(outDir, { recursive: true });
  // Ưu tiên H.264 (avc1) + AAC (mp4a): YouTube hay đẩy AV1/VP9 + Opus cho video nhỏ/dọc —
  // nhét vào MP4 thì QuickTime/macOS không phát được (đã dính thật 29/11: file AV1+Opus).
  const fmt = audioOnly ? 'ba/b' : `bv*[height<=${quality}][vcodec^=avc1]+ba[acodec^=mp4a]/b[height<=${quality}][vcodec^=avc1]/bv*[height<=${quality}]+ba/b[height<=${quality}]/b`;
  const ff = await ensureFfmpeg(opts.log);
  let lastFile = '';
  // yt-dlp tự ghi đường dẫn file kết quả ra file tạm này (after_move) — nguồn chắc chắn nhất:
  // bóc từ dòng tiến độ hay trượt khi file đã tồn tại ("has already been downloaded" thì
  // không có dòng Destination/Merger nào) → job "xong" mà không có file, mất nút Mở thư mục.
  const printFile = path.join(os.tmpdir(), 'vidhoa-dl-' + process.pid + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6) + '.txt');
  const attempt = async (useBrowserCookies, extra) => {
    lastFile = '';
    const args = [...COMMON, '-f', fmt, '--ffmpeg-location', ff, '--print-to-file', 'after_move:%(filepath)s', printFile, ...(extra || []),
      // Bắt buộc: CDN Bilibili (Akamai) trả lỗi 567 cho request nguyên file từ ngoài Trung Quốc — tải theo chunk Range thì qua (đã kiểm chứng 28/11/2026, tải + ghép thành công MP4 9,5MB)
      '--http-chunk-size', '10M',
      '--merge-output-format', 'mp4', '--embed-thumbnail', '--no-mtime',
      '-o', path.join(outDir, '%(title).80s [%(id)s].%(ext)s'),
      '--newline', '--progress-template', 'download:%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress.filename)s'];
    if (audioOnly) args.push('-x', '--audio-format', 'mp3');
    if (cookiesFile) args.push('--cookies', cookiesFile);
    if (useBrowserCookies && cookiesFromBrowser) args.push('--cookies-from-browser', cookiesFromBrowser);
    args.push(url);
    await run(args, {
      shouldStop,
      onSpawn: (c) => registerProc && registerProc(c),
      onStdout: (chunk) => {
        for (const line of chunk.split('\n')) {
          const m = line.match(/^download:([\d.]+)%\|([^|]*)\|([^|]*)\|(.*)$/);
          if (m) {
            lastFile = m[4].trim();
            if (onProgress) onProgress({ percent: parseFloat(m[1]), speed: m[2].trim(), eta: m[3].trim(), filename: lastFile });
          }
          const dest = line.match(/\[download\] Destination: (.+)$/);
          if (dest) lastFile = dest[1].trim();
          const already = line.match(/\[download\] (.+) has already been downloaded/);
          if (already) lastFile = already[1].trim();
          const merged = line.match(/\[Merger\] Merging formats into "(.+)"/);
          if (merged) lastFile = merged[1].trim();
          const audio = line.match(/\[ExtractAudio\] Destination: (.+)$/);
          if (audio) lastFile = audio[1].trim();
          // yt-dlp bước sang hậu xử lý (ghép hình+tiếng, tách MP3, gắn bìa...):
          // báo giai đoạn xử lý để hàng đợi không đứng yên ở "Đang tải 100%".
          // yt-dlp không in % của bước này nên % để 0, chỉ đổi nhãn trạng thái.
          if (/^\[(Merger|ExtractAudio|EmbedThumbnail|Metadata|Fixup[^\]]*)\]/.test(line) && onProgress) onProgress({ percent: 0, phase: 'processing', speed: '', eta: '', filename: lastFile });
        }
      },
    });
    try { const pf = fs.readFileSync(printFile, 'utf8').trim().split('\n').pop().trim(); if (pf) lastFile = pf; } catch (_) {}
    return lastFile;
  };
  try {
    if (ytStrategies(url) && !cookiesFile) {
      let lastErr = null;
      const combos = [[true, null], [false, null], [false, ['--extractor-args', 'youtube:player_client=tv,ios,web_safari']]];
      for (const [bc, extra] of combos) {
        if (shouldStop && shouldStop()) throw new Error('Đã tạm dừng');
        try { return await attempt(bc, extra); } catch (e) { if (shouldStop && shouldStop()) throw e; lastErr = e; }
      }
      throw lastErr;
    }
    try { return await attempt(true, null); }
    catch (e) {
      // Lỗi đọc cookie trình duyệt (macOS chặn Keychain là hay gặp nhất) không được làm hỏng lần tải:
      // thử lại ngay không kèm cookie trình duyệt (cookie file riêng của job vẫn giữ).
      if (!(shouldStop && shouldStop()) && cookiesFromBrowser && /cookie/i.test(e.rawErr || e.message || '')) return attempt(false, null);
      throw e;
    }
  } finally { try { fs.unlinkSync(printFile); } catch (_) {} }
}

module.exports = { setBinDir, ensureYtDlp, ensureFfmpeg, probe, probeChannel, download, ffmpegPath, friendlyError };
