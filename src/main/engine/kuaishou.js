'use strict';
// Parser SSR Kuaishou: trang share mobile chứa sẵn link mp4 trực tiếp (đã kiểm chứng 28/11/2026, không cần đăng nhập)
const fs = require('fs');
const https = require('https');

const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function fetchText(url, redirects = 6) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': MOBILE_UA, 'Accept-Language': 'zh-CN,zh;q=0.9' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && redirects > 0) {
        res.resume();
        return resolve(fetchText(res.headers.location, redirects - 1));
      }
      if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    }).on('error', reject);
  });
}

async function probe(url) {
  const html = await fetchText(url);
  const mp4s = [...new Set(html.match(/https:[^"'\s]*\.mp4[^"'\s]*/g) || [])].map((u) => u.replace(/\\u002F/g, '/').replace(/\\/g, ''));
  if (!mp4s.length) throw new Error('Không bóc được link video từ trang chia sẻ Kuaishou (link có thể đã hết hạn).');
  const titleM = html.match(/"caption":"([^"]{1,120})"/) || html.match(/<title>([^<]{1,120})<\/title>/);
  const authorM = html.match(/"userName":"([^"]{1,60})"/);
  const coverM = html.match(/https:[^"'\s]*cover[^"'\s]*\.(?:jpg|webp)[^"'\s]*/);
  return {
    id: (url.match(/short-video\/([\w-]+)/) || url.match(/photo\/([\w-]+)/) || [])[1] || Date.now().toString(),
    title: titleM ? titleM[1] : 'Video Kuaishou', uploader: authorM ? authorM[1] : '',
    duration: 0, thumbnail: coverM ? coverM[0].replace(/\\/g, '') : '', webpageUrl: url,
    heights: [1080], directUrl: mp4s[0],
  };
}

function downloadDirect(directUrl, dest, onProgress, registerProc, extraHeaders) {
  return new Promise((resolve, reject) => {
    const req = https.get(directUrl, { headers: { 'User-Agent': MOBILE_UA, ...(extraHeaders || {}) } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) { res.resume(); return resolve(downloadDirect(res.headers.location, dest, onProgress, registerProc, extraHeaders)); }
      if (res.statusCode !== 200 && res.statusCode !== 206) return reject(new Error('HTTP ' + res.statusCode));
      const total = parseInt(res.headers['content-length'] || '0', 10);
      let got = 0; const started = Date.now();
      const out = fs.createWriteStream(dest);
      res.on('data', (c) => {
        got += c.length;
        if (onProgress && total) onProgress({ percent: Math.round((got / total) * 1000) / 10, speed: ((got / 1048576) / Math.max(1, (Date.now() - started) / 1000)).toFixed(1) + ' MiB/s', eta: '', filename: dest });
      });
      res.on('error', (e) => { out.destroy(); reject(e); });
      res.pipe(out);
      out.on('finish', () => out.close(() => {
        if (total && got < total) return reject(new Error('Luồng tải về chưa đủ dữ liệu (' + got + '/' + total + ' byte)'));
        resolve(dest);
      }));
      out.on('error', reject);
    });
    req.setTimeout(45000, () => req.destroy(new Error('Hết thời gian chờ CDN')));
    req.on('error', reject);
    if (registerProc) registerProc({ kill: () => req.destroy(new Error('Đã tạm dừng')) });
  });
}

module.exports = { probe, downloadDirect };
