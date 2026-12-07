'use strict';
// Engine yt-dlp: tự tải binary khi thiếu, probe, tải có tiến độ, kéo playlist/kênh
const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const { spawn } = require('child_process');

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
async function ensureFfmpeg(log) {
  const p = path.join(binDir, ffmpegName());
  if (fs.existsSync(p)) return p;
  const sys = ffmpegPath();
  if (sys !== 'ffmpeg') return sys; // máy đã có ffmpeg (Homebrew) — dùng luôn, khỏi tải
  try {
    fs.mkdirSync(binDir, { recursive: true });
    if (process.platform === 'darwin') {
      const zip = path.join(binDir, 'ffmpeg.zip');
      if (log) log('Đang tải công cụ ghép video (ffmpeg) lần đầu...');
      await downloadFile('https://evermeet.cx/ffmpeg/getrelease/zip', zip);
      await new Promise((res, rej) => {
        const c = spawn('/usr/bin/unzip', ['-o', zip, 'ffmpeg', '-d', binDir]);
        c.on('close', (code) => (code === 0 ? res() : rej(new Error('Giải nén ffmpeg lỗi ' + code))));
        c.on('error', rej);
      });
      fs.chmodSync(p, 0o755);
      fs.unlinkSync(zip);
      return p;
    }
    if (process.platform === 'win32') {
      const zip = path.join(binDir, 'ffmpeg.zip');
      const tmp = path.join(binDir, 'fftmp');
      if (log) log('Đang tải công cụ ghép video (ffmpeg) lần đầu...');
      await downloadFile('https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip', zip);
      await new Promise((res, rej) => {
        const c = spawn('tar', ['-xf', zip, '-C', binDir]);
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
          if (fs.statSync(fp).isDirectory() && !fp.startsWith(tmp)) stack.push(fp);
        }
      }
      try { fs.unlinkSync(zip); } catch {}
      return fs.existsSync(p) ? p : 'ffmpeg';
    }
  } catch { /* rơi xuống dùng ffmpeg hệ thống nếu có */ }
  return ffmpegPath();
}

function downloadFile(url, dest, redirects = 5) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'VidHoa' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && redirects > 0) {
        res.resume();
        return resolve(downloadFile(res.headers.location, dest, redirects - 1));
      }
      if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
      const out = fs.createWriteStream(dest);
      res.pipe(out);
      out.on('finish', () => out.close(resolve));
      out.on('error', reject);
    }).on('error', reject);
  });
}

async function ensureYtDlp(log) {
  const p = binPath();
  if (fs.existsSync(p)) return p;
  fs.mkdirSync(binDir, { recursive: true });
  const asset = process.platform === 'win32' ? 'yt-dlp.exe' : (process.platform === 'darwin' ? 'yt-dlp_macos' : 'yt-dlp');
  const url = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/' + asset;
  if (log) log('Đang tải engine yt-dlp lần đầu...');
  await downloadFile(url, p);
  if (process.platform !== 'win32') fs.chmodSync(p, 0o755);
  return p;
}

function run(args, opts = {}) {
  return new Promise(async (resolve, reject) => {
    let exe;
    try { exe = await ensureYtDlp(opts.log); } catch (e) { return reject(e); }
    const child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'] });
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
  if (/Fresh cookies/i.test(err)) return 'Nền tảng này chặn cách bóc link trực tiếp. Với Douyin: mở mục Lướt web, mở video trong đó rồi bấm "⬇ Tải video ở trang này" — app bắt luồng qua trình duyệt khách thật nên qua được.';
  if (/Unsupported URL/i.test(err)) return 'Link này yt-dlp không hỗ trợ trực tiếp.';
  if (/HTTP Error 403/i.test(err)) return 'Máy chủ video từ chối (403) — thử lại sau hoặc chọn chất lượng thấp hơn.';
  if (/timed out/i.test(err)) return 'Quá thời gian chờ — kiểm tra mạng rồi thử lại.';
  if (/No video formats/i.test(err)) return 'Không tìm thấy video (có thể là bài ảnh, hoặc link thiếu mã chia sẻ).';
  if (/VIP|大会员|premium only|paywall/i.test(err)) return 'Tập này là nội dung Hội viên của Bilibili — cần tài khoản Premium mới tải được. Các tập không có nhãn Hội viên vẫn tải bình thường.';
  if (/Errno 2|ffmpeg/i.test(err)) return 'Thiếu công cụ ghép hình+tiếng (ffmpeg) trên máy — hãy cập nhật app lên bản mới nhất (app tự tải ffmpeg) rồi thử lại.';
  const line = (err || '').split('\n').filter((l) => l.startsWith('ERROR')).pop();
  return line ? line.replace(/^ERROR:\s*\[[^\]]*\]\s*[^:]*:\s*/, '') : '';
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
  const { outDir, quality = 1080, audioOnly = false, cookiesFile, cookiesFromBrowser, onProgress, registerProc } = opts;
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
        try { return await attempt(bc, extra); } catch (e) { lastErr = e; }
      }
      throw lastErr;
    }
    try { return await attempt(true, null); }
    catch (e) {
      // Lỗi đọc cookie trình duyệt (macOS chặn Keychain là hay gặp nhất) không được làm hỏng lần tải:
      // thử lại ngay không kèm cookie trình duyệt (cookie file riêng của job vẫn giữ).
      if (cookiesFromBrowser && /cookie/i.test(e.rawErr || e.message || '')) return attempt(false, null);
      throw e;
    }
  } finally { try { fs.unlinkSync(printFile); } catch (_) {} }
}

module.exports = { setBinDir, ensureYtDlp, ensureFfmpeg, probe, probeChannel, download, ffmpegPath, friendlyError };
