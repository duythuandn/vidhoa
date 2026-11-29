'use strict';
// Hà Mã (河马剧场): web chính thức kuaikaw.cn (Next.js) — KHÔNG tài khoản, không ký.
// Dữ liệu qua route JSON của Next (_next/data/<buildId>/...). Tập miễn phí (isCharge=0)
// có sẵn MP4 720p trực tiếp trong dữ liệu trang; tập thu phí web không phát link cho khách
// (đã kiểm chứng 29/11/2026, báo cáo ~/workspace/research-xifan-hema/HEMA.md).
const https = require('https');

const HOST = 'https://www.kuaikaw.cn';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
let buildId = 'hmjc_20251016';

function getText(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': UA } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('Hà Mã trả HTTP ' + res.statusCode)); }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
}

async function ensureBuildId() {
  try {
    const html = await getText(HOST + '/');
    const m = /"buildId":"([^"]+)"/.exec(html);
    if (m) buildId = m[1];
  } catch (_) {}
  return buildId;
}

async function pageProps(route) {
  const bid = await ensureBuildId();
  const txt = await getText(HOST + '/_next/data/' + bid + '/' + route + '.json');
  const d = JSON.parse(txt);
  return d.pageProps || {};
}

function mapBook(b) {
  return {
    id: String(b.bookId || ''), title: b.bookName || '', cover: b.coverWap || '',
    total: +(b.totalChapterNum || 0) || 0, sub: b.statusDesc || '', desc: b.introduction || '',
  };
}

async function home() {
  const pp = await pageProps('index');
  const columns = (pp.seoColumnVos || []).map((c) => ({
    name: c.columnName || c.name || 'Danh sách',
    items: (c.bookInfos || []).map(mapBook).filter((x) => x.id && x.title),
  })).filter((c) => c.items.length);
  const types = (pp.typeThreeList || [])
    .map((t) => ({ id: (t.typeThreeIds || [])[0], name: t.name || '' }))
    .filter((t) => t.id && t.name);
  return { columns, types };
}

async function browse(typeId) {
  const pp = await pageProps('browse/' + typeId);
  return {
    typeName: pp.typeName || '',
    page: pp.page || 1, pages: pp.pages || 1,
    items: (pp.bookList || []).map(mapBook).filter((x) => x.id && x.title),
  };
}

async function seriesDetail(bookId) {
  const pp = await pageProps('drama/' + bookId);
  const bi = pp.bookInfoVo || {};
  if (!bi.bookId) throw new Error('Không mở được bộ này trên Hà Mã');
  const episodes = (pp.chapterList || []).map((c) => {
    const vv = c.chapterVideoVo || {};
    return {
      n: c.chapterIndex || 0, id: String(c.chapterId || ''), title: c.chapterName || '',
      charge: String(c.isCharge) === '1',
      url: vv.mp4720p || vv.mp4 || vv.vodMp4Url || '',
    };
  }).filter((e) => e.n >= 1).sort((a, b) => a.n - b.n);
  return {
    id: String(bi.bookId), title: bi.bookName || '', cover: bi.coverWap || '',
    desc: bi.introduction || '', total: +(bi.totalChapterNum || 0) || episodes.length, episodes,
  };
}

module.exports = { home, browse, seriesDetail };
