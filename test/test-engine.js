'use strict';
// Test engine bằng link thật — chạy: VIDHOA_BIN_DIR=../china-downloader-test/tools node test/test-engine.js
process.env.VIDHOA_BIN_DIR = process.env.VIDHOA_BIN_DIR || require('path').join(__dirname, '..', '..', 'china-downloader-test', 'tools');
const parse = require('../src/main/engine/parse');
const ytdlp = require('../src/main/engine/ytdlp');
const ks = require('../src/main/engine/kuaishou');
const fs = require('fs');
const path = require('path');

(async () => {
  let pass = 0, fail = 0;
  const check = (name, ok, extra = '') => { console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (extra ? ' | ' + extra : '')); ok ? pass++ : fail++; };

  // 1. Bóc link từ văn share
  const urls = parse.extractUrls('7.43 pda:/ xem nè https://v.douyin.com/L5pbfdP/ 复制此链接，打开抖音');
  check('extractUrls từ văn share Douyin', urls[0] === 'https://v.douyin.com/L5pbfdP/', urls.join(','));
  check('detect bilibili', parse.detectPlatform('https://www.bilibili.com/video/BV1x/').id === 'bilibili');
  check('detect kuaishou', parse.detectPlatform('https://v.kuaishou.com/abc').id === 'kuaishou');
  check('detect xiaohongshu', parse.detectPlatform('http://xhslink.com/a/x').id === 'xiaohongshu');
  check('isChannel bilibili space', parse.isChannelUrl('https://space.bilibili.com/315554376/video'));

  // 2. Bilibili probe
  try {
    const info = await ytdlp.probe('https://www.bilibili.com/video/BV1d91xzcExU/');
    check('Bilibili probe', !!info.title && info.heights.includes(1080), info.title + ' | heights=' + info.heights.join(','));
  } catch (e) { check('Bilibili probe', false, e.message); }

  // 3. Bilibili kéo cả kênh
  try {
    const ch = await ytdlp.probeChannel('https://space.bilibili.com/315554376/video', 5);
    check('Bilibili kéo kênh', ch.entries.length === 5, ch.entries.map((e) => e.id).join(','));
  } catch (e) { check('Bilibili kéo kênh', false, e.message); }

  // 4. Kuaishou probe qua SSR + thử downloadDirect (dừng sau ~15s, kiểm tra phần file đã về)
  try {
    const info = await ks.probe('https://v.kuaishou.com/2yAnzeZ');
    check('Kuaishou SSR probe', !!info.directUrl, info.title);
    const dest = path.join(__dirname, 'ks_test.mp4');
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
    let proc = null;
    const p = ks.downloadDirect(info.directUrl, dest, () => {}, (pr) => { proc = pr; }).catch(() => {});
    setTimeout(() => { if (proc) proc.kill(); }, 15000);
    await p;
    const size = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
    const head = size > 8 ? fs.readFileSync(dest).subarray(4, 8).toString() : '';
    check('Kuaishou tải file thật (downloadDirect)', size > 200000 && head === 'ftyp', size + ' bytes, ftyp=' + head);
  } catch (e) { check('Kuaishou SSR/tải', false, e.message); }

  // 5. Douyin: kỳ vọng lỗi cookie thân thiện (không có cookie trên máy test này)
  try {
    await ytdlp.probe('https://www.douyin.com/video/7521023890996514083');
    check('Douyin probe (không cookie)', true, 'probe được — tốt hơn kỳ vọng');
  } catch (e) {
    check('Douyin báo lỗi cookie thân thiện', /cookie khách/i.test(e.message), e.message.slice(0, 90));
  }

  console.log('\nTổng: ' + pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})();
