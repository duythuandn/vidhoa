'use strict';
// Kho phim bộ Bilibili (PGC): danh mục phim bộ/hoạt hình/điện ảnh/tài liệu/show + chi tiết từng bộ (danh sách tập)
// Dùng API công khai của Bilibili, KHÔNG cần đăng nhập. Tập miễn phí tải được (tối đa 480p khi chưa đăng nhập), tập có nhãn Hội viên cần tài khoản Premium.
const https = require('https');

function getJSON(url) {
  return new Promise((resolve, reject) => {
    https.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        Referer: 'https://www.bilibili.com/',
      },
    }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('Bilibili trả HTTP ' + res.statusCode)); }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('Không đọc được dữ liệu từ Bilibili')); } });
    }).on('error', reject);
  });
}

function httpsImg(u) { return (u || '').replace(/^http:\/\//, 'https://'); }

// seasonType: 2=Phim bộ, 4=Hoạt hình, 1=Điện ảnh, 3=Tài liệu, 7=Show
async function listSeries(seasonType, page = 1, pagesize = 24) {
  const url = `https://api.bilibili.com/pgc/season/index/result?sort=0&page=${page}&pagesize=${pagesize}&type=1&season_type=${seasonType}`;
  const d = await getJSON(url);
  if (d.code !== 0) throw new Error('Bilibili từ chối: ' + (d.message || d.code));
  const items = (d.data.list || []).map((it) => {
    const m = /ss(\d+)/.exec(it.link || '');
    return {
      seasonId: it.season_id || (m ? +m[1] : null),
      title: it.title || '',
      cover: httpsImg(it.cover),
      sub: it.index_show || '',
      badge: it.badge || '',
      link: it.link || '',
    };
  }).filter((x) => x.seasonId && x.title);
  return { items, hasNext: !!d.data.has_next };
}

// Trả về đúng khuôn openSeries() của renderer: {kind, platform, platformName, url, channelTitle, cover, note, entries}
async function seasonDetail(seasonId) {
  const d = await getJSON(`https://api.bilibili.com/pgc/view/web/season?season_id=${seasonId}`);
  if (d.code !== 0 || !d.result) throw new Error('Không mở được bộ này: ' + (d.message || d.code));
  const r = d.result;
  const entries = (r.episodes || []).map((e, i) => ({
    id: 'ep' + e.id,
    title: 'Tập ' + (i + 1) + (e.title && isNaN(+e.title) ? ': ' + e.title : '') + (e.long_title ? ' — ' + e.long_title : ''),
    url: 'https://www.bilibili.com/bangumi/play/ep' + e.id,
    duration: Math.round((e.duration || 0) / 1000),
    thumbnail: httpsImg(e.cover),
    vip: /会员|VIP/i.test(e.badge || ''),
  }));
  return {
    kind: 'channel', platform: 'bilibili', platformName: 'Bilibili',
    url: 'https://www.bilibili.com/bangumi/play/ss' + seasonId,
    channelTitle: r.title || '', cover: httpsImg(r.cover),
    note: 'Phim bộ Bilibili — chưa đăng nhập tải tối đa 480p; tập có nhãn Hội viên cần tài khoản Premium',
    entries,
  };
}

// Video lẻ đang thịnh hành trên Bilibili (trang chủ UGC) — bấm vào là tải luôn, không qua màn chi tiết
async function listPopular(page = 1, pagesize = 24) {
  const d = await getJSON(`https://api.bilibili.com/x/web-interface/popular?ps=${pagesize}&pn=${page}`);
  if (d.code !== 0) throw new Error('Bilibili từ chối: ' + (d.message || d.code));
  const items = (d.data.list || []).map((v) => ({
    bvid: v.bvid,
    title: v.title || '',
    cover: httpsImg(v.pic),
    author: (v.owner && v.owner.name) || '',
    duration: v.duration || 0,
    play: (v.stat && v.stat.view) || 0,
  })).filter((x) => x.bvid && x.title);
  return { items, hasNext: !d.data.no_more };
}

module.exports = { listSeries, seasonDetail, listPopular };
