'use strict';
// Tây Phạn (西饭短剧, hệ OPPO HeyTap): API khách MỞ — không tài khoản, không cookie,
// không chữ ký (đã kiểm chứng 29/11/2026, báo cáo ~/workspace/research-xifan-hema/XIFAN.md).
// Tập có cờ unlock=true tải trọn; tập khoá cổng video302 chỉ cho file rút gọn (~1/2 dung lượng).
const https = require('https');

const BASE = 'https://xifan-api-cn.youlishipin.com';
const FIXED = 'version=2001001&androidVersionCode=28';
const UA = 'Mozilla/5.0';

function getJSON(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': UA } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('Tây Phạn trả HTTP ' + res.statusCode)); }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('Không đọc được dữ liệu từ Tây Phạn')); } });
    }).on('error', reject);
  });
}

function stripTags(s) { return String(s || '').replace(/<[^>]+>/g, ''); }

function mapItem(v) {
  return {
    key: (v.source || '') + ':' + (v.duanjuId || ''),
    source: v.source || '', id: String(v.duanjuId || ''),
    title: stripTags(v.title), cover: v.coverImageUrl || '',
    total: v.total || 0, desc: v.desc || '',
  };
}

function contentsOf(d) {
  const els = (d.result && d.result.elements) || [];
  const out = [];
  for (const el of els) for (const c of (el.contents || [])) if (c.duanjuVo) out.push(mapItem(c.duanjuVo));
  return out;
}

async function categories() {
  const d = await getJSON(BASE + '/xifan/drama/portalPage?reqType=duanjuCategory&' + FIXED);
  if (d.ret !== 0) throw new Error('Tây Phạn từ chối: ' + d.ret);
  const seen = new Set(); const out = [];
  for (const el of (d.result.elements || [])) for (const c of (el.contents || [])) {
    const v = c.categoryItemVo;
    if (v && v.oppoCategory && !seen.has(v.oppoCategory)) { seen.add(v.oppoCategory); out.push({ id: v.categoryId, name: v.oppoCategory }); }
  }
  return out;
}

async function listCategory(cat, offset = 0) {
  const url = BASE + '/xifan/drama/portalPage?reqType=aggregationPage&offset=' + offset +
    '&categoryId=' + encodeURIComponent(cat.id) + '&categoryNames=' + encodeURIComponent(cat.name) +
    '&categoryVersion=1&' + FIXED;
  const d = await getJSON(url);
  if (d.ret !== 0) throw new Error('Tây Phạn từ chối: ' + d.ret);
  return { items: contentsOf(d), hasMore: !!(d.result && d.result.hasMore), nextOffset: (d.result && d.result.offset) || 0 };
}

async function search(keyword, page = 1) {
  const d = await getJSON(BASE + '/xifan/search/getSearchList?keyword=' + encodeURIComponent(keyword) + '&pageIndex=' + page + '&' + FIXED);
  if (d.ret !== 0) throw new Error('Tây Phạn từ chối: ' + d.ret);
  return { items: contentsOf(d) };
}

async function seriesDetail(source, id) {
  const d = await getJSON(BASE + '/xifan/drama/getDuanjuInfo?source=' + encodeURIComponent(source) + '&duanjuId=' + encodeURIComponent(id) + '&' + FIXED);
  if (d.ret !== 0 || !d.result) throw new Error('Không mở được bộ này trên Tây Phạn');
  const r = d.result;
  const episodes = (r.episodeList || []).map((e) => ({
    n: e.index || 0, id: String(e.episodeId || ''), duration: Math.round(e.videoDuration || 0),
    unlock: !!e.unlock, playUrl: e.playUrl || '',
  })).filter((e) => e.n >= 1).sort((a, b) => a.n - b.n);
  return {
    id: String(r.duanjuId || id), source: r.source || source, title: r.title || '',
    cover: r.coverImageUrl || '', desc: r.desc || '', total: r.total || episodes.length, episodes,
  };
}

// playUrl là cổng 302 -> file MP4 ký sẵn (hạn ~1 giờ): đi theo chuyển hướng lấy URL cuối ngay trước khi tải.
function resolvePlay(playUrl) {
  return new Promise((resolve, reject) => {
    const hop = (url, n) => {
      https.get(url, { headers: { 'User-Agent': UA } }, (res) => {
        res.resume();
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          if (n <= 0) return reject(new Error('Chuyển hướng quá nhiều lần'));
          return hop(new URL(res.headers.location, url).toString(), n - 1);
        }
        if (res.statusCode === 200 || res.statusCode === 206) return resolve(url);
        reject(new Error('Tây Phạn trả HTTP ' + res.statusCode + ' khi lấy link phát'));
      }).on('error', reject);
    };
    hop(playUrl, 5);
  });
}

module.exports = { categories, listCategory, search, seriesDetail, resolvePlay };
