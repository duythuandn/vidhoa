'use strict';
// Hongguo (红果短剧) — dữ liệu lấy từ chính trang web chính thức hongguoduanju.com (bản PC).
// Trang chủ và trang xem đều render sẵn dữ liệu phía server (không cần đăng nhập):
//  - Trang chủ: danh sách bộ (series_id, tên, bìa) nằm trong dữ liệu nhúng của trang.
//  - Trang /player/<series_id>: JSON-LD liệt kê các tập MỞ cho khách kèm mã video (vid),
//    tổng số tập và số tập mở (accessible_episode_cnt — thường là 5).
// File /video/public/<vid>/360p.mp4 trên trang chỉ là đoạn xem thử 10 giây (đã kiểm chứng) —
// KHÔNG dùng. Luồng video thật chạy trong trình duyệt nhúng khi mở trang xem của tập,
// app bắt ở tầng mạng như với Douyin rồi tải về.
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const BASE = 'https://hongguoduanju.com';

async function fetchText(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('Hongguo trả lỗi HTTP ' + r.status);
  return r.text();
}
function unesc(s) { return String(s || '').replace(/\\u002F/g, '/').replace(/\\\//g, '/'); }

// Danh sách bộ từ trang chủ (banner + các dải đề xuất) — đủ cho một kho phim ngắn trong app.
async function listHome() {
  const html = await fetchText(BASE + '/');
  const out = []; const seen = new Set();
  const re = /"series_id":"(\d{10,})"/g; let m;
  while ((m = re.exec(html)) && out.length < 60) {
    const id = m[1]; if (seen.has(id)) continue;
    const win = html.slice(Math.max(0, m.index - 200), m.index + 1500);
    const name = /"series_name":"([^"]{1,80})"/.exec(win);
    if (!name) continue; // chỉ lấy mục có đủ tên (bỏ các tham chiếu phụ)
    const cover = /"series_cover":"([^"]+)"/.exec(win);
    const cnt = /"episode_cnt":(\d+)/.exec(win) || /"episode_count":(\d+)/.exec(win);
    const score = /"score":"?([\d.]+)"?/.exec(win);
    seen.add(id);
    out.push({ id, title: name[1], cover: cover ? unesc(cover[1]) : '', episodeCount: cnt ? parseInt(cnt[1], 10) : 0, score: score ? score[1] : '' });
  }
  return out;
}

// Chi tiết 1 bộ: tổng số tập + danh sách tập mở cho khách (kèm vid để mở trang xem đúng tập).
async function seriesDetail(seriesId) {
  const html = await fetchText(BASE + '/player/' + seriesId);
  const total = parseInt((/"episode_cnt":(\d+)/.exec(html) || [])[1] || '0', 10);
  const accessible = parseInt((/"accessible_episode_cnt":(\d+)/.exec(html) || [])[1] || '0', 10);
  let title = ''; let cover = ''; let desc = ''; const eps = new Map();
  const ldRe = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g; let lm;
  const walk = (nd) => {
    if (!nd || typeof nd !== 'object') return;
    if (Array.isArray(nd)) { nd.forEach(walk); return; }
    if (nd['@type'] === 'VideoObject') {
      if (!title && nd.name) title = String(nd.name).replace(/ 第1集.*$/, '');
      if (nd.thumbnailUrl && nd.thumbnailUrl[0] && !cover) cover = nd.thumbnailUrl[0];
      if (nd.image && !cover) cover = typeof nd.image === 'string' ? nd.image : '';
      if (!desc && nd.description) desc = nd.description;
      const cu = /\/video\/public\/(v1_[A-Za-z0-9_-]+)\//.exec(nd.contentUrl || '');
      if (cu && !eps.has(1)) eps.set(1, { n: 1, vid: cu[1] });
    }
    if (nd['@type'] === 'TVEpisode') {
      const vm = /\/player\/\d+\/(v1_[A-Za-z0-9_-]+)/.exec(nd.url || nd['@id'] || '');
      const n = parseInt(nd.episodeNumber || '0', 10);
      if (vm && n) eps.set(n, { n, vid: vm[1] });
    }
    Object.values(nd).forEach(walk);
  };
  while ((lm = ldRe.exec(html))) {
    let data; try { data = JSON.parse(lm[1]); } catch (_) { continue; }
    walk(data);
  }
  if (!title) { const t = /<title>([^<]+)<\/title>/.exec(html); if (t) title = t[1].split('-')[0].trim(); }
  const episodes = [...eps.values()].sort((a, b) => a.n - b.n)
    .map((e) => ({ n: e.n, vid: e.vid, title: 'Tập ' + e.n, playerUrl: BASE + '/player/' + seriesId + '/' + e.vid }));
  // protectedPlayback: cờ trong chính dữ liệu SSR của Hongguo — bộ nào bật cờ này thì
  // file trên CDN web là MP4 mã hoá CENC (đã soi cấu trúc file 28/11/2026: encv/sinf,
  // schm=cenc, KID trong tenc), tải thẳng về giải mã ra hình rác. Đường tải đúng là
  // kênh API app (engine/hongguo_api.js): lấy spade_a -> suy khoá -> ffmpeg giải mã.
  const prot = /"protectedPlayback":true/.exec(html);
  return { id: String(seriesId), title: title || ('Hongguo ' + seriesId), cover, desc, total, accessible: accessible || episodes.length, episodes, protected: !!prot };
}

// ---------- Kho phim: thể loại / xếp hạng / tìm kiếm (dữ liệu SSR + API web, không ký) ----------
// Trang thể loại /category/<slug> và xếp hạng /rank/<slug> nhúng sẵn danh sách trong
// _ROUTER_DATA (recommendList / rankList) kèm phân trang tường minh; tìm kiếm có API
// nội bộ /api/search/result của chính trang web. Đều là dữ liệu công khai cho khách.
function extractJsonArray(html, key) {
  const i = html.indexOf('"' + key + '"');
  if (i < 0) return null;
  const start = html.indexOf('[', i);
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let k = start; k < html.length; k++) {
    const c = html[k];
    if (esc) { esc = false; continue; }
    if (c === '\\') { esc = true; continue; }
    if (c === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (c === '[') depth++;
    else if (c === ']') { depth--; if (depth === 0) { try { return JSON.parse(html.slice(start, k + 1)); } catch (_) { return null; } } }
  }
  return null;
}
function totalPagesOf(html) {
  const m = /"totalPages":(\d+)/.exec(html);
  return m ? parseInt(m[1], 10) : 1;
}
function normCatItem(it) {
  return {
    id: String(it.series_id || ''), title: it.series_name || '',
    cover: it.series_cover || '', episodeCount: parseInt(it.episode_cnt || '0', 10) || 0,
    score: it.rating ? String(it.rating) : '', desc: it.series_intro || '',
    tags: Array.isArray(it.tags) ? it.tags.slice(0, 4) : [],
    rightText: it.episode_right_text || '',
  };
}
async function listCategory(slug, page) {
  const p = Math.max(1, parseInt(page || '1', 10) || 1);
  const html = await fetchText(BASE + '/category/' + slug + (p > 1 ? '?page=' + p : ''));
  const arr = extractJsonArray(html, 'recommendList') || [];
  return { items: arr.map(normCatItem).filter((x) => x.id), page: p, totalPages: totalPagesOf(html) };
}
async function listRank(slug, page) {
  const p = Math.max(1, parseInt(page || '1', 10) || 1);
  const html = await fetchText(BASE + '/rank/' + slug + (p > 1 ? '?page=' + p : ''));
  const arr = extractJsonArray(html, 'rankList') || [];
  const items = arr.map((it) => ({
    id: String(it.seriesId || it.id || ''), title: it.title || '', cover: it.cover || '',
    episodeCount: Array.isArray(it.episodeVids) ? it.episodeVids.length : 0,
    rank: it.rank || 0, heat: it.heatText || '', desc: it.description || '',
    tags: Array.isArray(it.tags) ? it.tags.slice(0, 4) : [],
  })).filter((x) => x.id);
  return { items, page: p, totalPages: totalPagesOf(html) };
}
async function searchWeb(query, page) {
  const p = Math.max(1, parseInt(page || '1', 10) || 1);
  const url = BASE + '/api/search/result?aid=8662&query=' + encodeURIComponent(String(query || '').slice(0, 80)) + '&page=' + p;
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json', 'Referer': BASE + '/' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('Tìm kiếm Hongguo trả lỗi HTTP ' + r.status);
  const j = await r.json();
  const items = [];
  for (const row of (j.searchList || [])) {
    const vd = row && row.video_data;
    if (!vd || !vd.series_id) continue;
    let heat = '';
    try { heat = (typeof vd.hot_score_data === 'string' ? JSON.parse(vd.hot_score_data.replace(/'/g, '"')) : vd.hot_score_data || {}).text || ''; } catch (_) {}
    items.push({
      id: String(vd.series_id), title: vd.series_title || vd.series_name || row.name || '',
      cover: vd.series_cover || '', episodeCount: parseInt(vd.episode_cnt || '0', 10) || 0,
      score: vd.rating ? String(vd.rating) : '', desc: vd.series_intro || '', heat,
      tags: [], rightText: vd.episode_right_text || '',
    });
  }
  return { items, page: p, totalPages: parseInt(j.totalPages || '1', 10) || 1, total: parseInt(j.totalCount || '0', 10) || 0, hasMore: !!j.hasMore };
}

module.exports = { listHome, seriesDetail, listCategory, listRank, searchWeb };
