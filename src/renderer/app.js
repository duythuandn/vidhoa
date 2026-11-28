'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
let S = { queue: [], library: [], authors: [], history: [], settings: {} };
let currentSeries = null; // {platform, platformName, url, channelTitle, entries, uploader}
let probeQuality = 1080;

function toast(msg, ms = 3400) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.add('hidden'), ms); }
function esc(s) { return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function fmtDur(sec) { if (!sec) return ''; sec = Math.round(sec); const m = Math.floor(sec / 60), s = sec % 60; return m + ':' + String(s).padStart(2, '0'); }
function platName(id) { return ({ douyin: 'Douyin', bilibili: 'Bilibili', xiaohongshu: 'Xiaohongshu', kuaishou: 'Kuaishou', weibo: 'Weibo', tiktok: 'TikTok', youtube: 'YouTube', acfun: 'AcFun', qq: 'Tencent Video', iqiyi: 'iQIYI', mgtv: 'MGTV', youku: 'Youku', hongguo: 'Hongguo', facebook: 'Facebook' })[id] || id; }

// ---------- Điều hướng ----------
$$('.nav-item').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.view === 'authors') {
    const owner = S.authors.find((x) => x.id === 'a-fb-tienthuan');
    if (owner) { openProfile(owner); return; }
  }
  showView(b.dataset.view);
}));
function showView(v) {
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  $$('.view').forEach((x) => x.classList.toggle('active', x.id === 'view-' + v));
  render();
}

// ---------- Kéo về / probe ----------
$('#paste-btn').addEventListener('click', doProbe);
$('#paste-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') doProbe(); });
$('#paste-input').addEventListener('paste', () => setTimeout(doProbe, 60));

async function doProbe() {
  const text = $('#paste-input').value.trim();
  if (!text) return;
  // Xiaohongshu: máy chủ của nó chặn khách lạ ngay từ cổng (đo thật: khách mới mở trang là bị
  // đẩy sang /login, yt-dlp cũng không qua được). Cửa khách còn lại là LINK CHIA SẺ (có mã
  // xsec_token uỷ quyền cho khách) mở trong trình duyệt nhúng — trình duyệt thật tự tạo danh
  // tính khách rồi phát video, app bắt luồng như Douyin. Nên link XHS dán vào sẽ đi đường này.
  const xhsUrl = (text.match(/https?:\/\/[^\s]+/g) || []).find((u) => /xiaohongshu\.com|xhslink\.com|rednote\.com/i.test(u));
  if (xhsUrl) {
    // Đã đo tận gốc (28/11): XHS chặn khách ở tầng máy chủ, vé xsec_token gắn với phiên
    // trình duyệt gốc nên mang sang app cũng bị đẩy sang /login. Theo quyết định của Tiến:
    // bỏ qua nguồn này, báo rõ thay vì mở ra rồi bị đá.
    $('#probe-result').innerHTML = '<p class="empty">Xiaohongshu hiện chặn khách hoàn toàn — VidHoa chưa tải được nguồn này (họ bắt đăng nhập ngay từ máy chủ, kể cả link chia sẻ). Các nguồn khác vẫn tải bình thường.</p>';
    toast('Xiaohongshu chặn khách — bỏ qua nguồn này');
    return;
  }
  // Hongguo: yt-dlp không có bộ bóc cho trang này — link dán vào phải đi đường kho Hongguo
  // (mở trang xem trong phiên khách, bắt luồng thật, qua cổng kiểm chứng) như nút tải tập.
  const hgUrl = (text.match(/https?:\/\/[^\s]+/g) || []).find((u) => /hongguoduanju\.com\/player\//i.test(u));
  if (hgUrl) { handleHongguoLink(hgUrl.replace(/[)\].,]+$/, '')); return; }
  const btn = $('#paste-btn'); btn.disabled = true; btn.textContent = 'Đang phân tích...';
  $('#probe-result').innerHTML = '<p class="empty">Đang phân tích link (lần đầu có thể lâu vì tải engine)...</p>';
  try {
    const r = await window.api.probeLink(text);
    if (r.kind === 'channel') openSeries(r);
    else renderProbeVideo(r);
  } catch (e) {
    $('#probe-result').innerHTML = '<p class="empty status-err">' + esc(e.message) + '</p>';
  } finally { btn.disabled = false; btn.textContent = '↓ Kéo về'; }
}

// Link Hongguo dán ở Trang chủ: link cả bộ -> mở trang bộ; link 1 tập -> thẻ tải tập đó.
async function handleHongguoLink(url) {
  const m = /\/player\/(\d{10,})(?:\/(v[01]_[A-Za-z0-9_-]+))?/.exec(url);
  if (!m) { toast('Link Hongguo này chưa đọc được'); return; }
  const seriesId = m[1]; const vid = m[2] || '';
  if (!vid) { openHgSeries(seriesId); toast('Đã mở bộ phim Hongguo — chọn tập để tải'); return; }
  $('#probe-result').innerHTML = '<p class="empty">Đang đọc thông tin tập phim…</p>';
  let title = 'Phim ngắn Hongguo'; let epTitle = 'Tập phim'; let cover = ''; let ep = null; let prot = false;
  try {
    const d = await window.api.hongguoSeries(seriesId);
    title = d.title; cover = d.cover || ''; prot = !!d.protected;
    ep = (d.episodes || []).find((x) => x.vid === vid) || null;
    if (ep) epTitle = ep.title;
  } catch (_) {}
  $('#probe-result').innerHTML =
    '<div class="probe-card">' + (cover ? '<img src="' + esc(cover) + '" alt="">' : '<div class="lib-ph">▶</div>') +
    '<div><div class="t">' + esc(title) + ' — ' + esc(epTitle) + '</div>' +
    '<div class="muted">Hongguo · tải bằng phiên khách, file qua cổng kiểm chứng hình ảnh</div>' +
    '<div class="quality-row"><button class="btn-primary" id="hg-link-dl">↓ Tải tập này</button></div></div></div>';
  $('#hg-link-dl').addEventListener('click', async () => {
    $('#probe-result').innerHTML = '';
    if (ep) { hgDownloadEpisode(seriesId, ep, title, cover, false, prot); return; }
    {
      const { list: cands, audioUrl } = await hgCollect(url);
      if (!cands.length) { toast('Chưa bắt được luồng — mở tập trong Lướt web, cho video chạy rồi thử lại'); return; }
      await window.api.enqueue({ url, platform: 'hongguo', title: title + ' — ' + epTitle, thumbnail: cover, quality: 1080, directUrl: cands[0], altUrls: cands.slice(1), audioUrl: audioUrl || undefined, minDur: 25, id: 'hongguo-' + vid });
      toast('Đã thêm vào hàng đợi tải'); showView('queue');
    }
  });
}

function qualityButtons(heights) {
  const opts = [480, 720, 1080, 2160].filter((h) => !heights || !heights.length || heights.some((x) => x >= h) || h === 480);
  return opts.map((h) => '<button data-h="' + h + '" class="' + (h === probeQuality ? 'sel' : '') + '">' + (h === 2160 ? '4K' : h + 'p') + '</button>').join('');
}

function renderProbeVideo(r) {
  probeQuality = S.settings.quality || 1080;
  $('#probe-result').innerHTML =
    '<div class="probe-card">' +
    (r.thumbnail ? '<img src="' + esc(r.thumbnail) + '" alt="">' : '<img alt="">') +
    '<div><div class="t">' + esc(r.title) + '</div>' +
    '<div class="muted">' + esc(r.uploader || '') + (r.duration ? ' · ' + fmtDur(r.duration) : '') + ' · <span class="plat">' + esc(r.platformName) + '</span></div>' +
    '<div class="quality-row"><span class="muted">Chất lượng:</span>' + qualityButtons(r.heights) +
    '<button class="btn-primary" id="pv-download">↓ Tải ngay</button>' +
    '<button class="btn-quiet" id="pv-mp3">Chỉ lấy MP3</button></div></div></div>';
  $$('#probe-result .quality-row button[data-h]').forEach((b) => b.addEventListener('click', () => { probeQuality = +b.dataset.h; $$('#probe-result .quality-row button[data-h]').forEach((x) => x.classList.toggle('sel', x === b)); }));
  $('#pv-download').addEventListener('click', () => { enqueueVideo(r, false); toast('Đã thêm vào hàng đợi tải'); showView('queue'); });
  $('#pv-mp3').addEventListener('click', () => { enqueueVideo(r, true); toast('Đã thêm vào hàng đợi (MP3)'); showView('queue'); });
}

function enqueueVideo(r, audioOnly) {
  window.api.enqueue({ url: r.webpageUrl || r.url, platform: r.platform, title: r.title, thumbnail: r.thumbnail, quality: probeQuality, audioOnly: !!audioOnly, directUrl: r.directUrl || undefined, cookiesFile: r.cookiesFile || undefined, id: r.platform + '-' + (r.id || Date.now()) });
}

// ---------- Chi tiết bộ / kênh ----------
function openSeries(r) {
  currentSeries = r;
  showView('series');
  document.querySelector('.series-foot').style.display = '';
  const downloaded = new Set(S.library.filter((x) => x.seriesId === r.url).map((x) => x.url));
  $('#series-head').innerHTML =
    '<div class="series-head">' + (r.cover || (r.entries[0] && r.entries[0].thumbnail) ? '<img src="' + esc(r.cover || r.entries[0].thumbnail) + '" alt="">' : '') +
    '<div><div class="s-title">' + esc(r.channelTitle || 'Bộ sưu tập') + '</div>' +
    '<div class="muted" style="margin:6px 0">' + esc(r.platformName) + ' · ' + r.entries.length + ' video · Không cần đăng nhập' + (r.note ? '<br>' + esc(r.note) : '') + '</div>' +
    '<div class="quality-row"><button class="btn-primary" id="s-all">↓ Tải tất cả ' + r.entries.length + ' tập</button>' +
    '<button class="btn-quiet" id="s-follow">＋ Theo dõi tác giả này</button></div></div></div>';
  $('#series-list-title').textContent = 'Danh sách tập (' + r.entries.length + ')';
  $('#series-grid').innerHTML = r.entries.map((e, i) => {
    const done = downloaded.has(e.url);
    return '<div class="ep-card">' + (e.thumbnail ? '<img src="' + esc(e.thumbnail) + '" alt="">' : '<img alt="">') +
      (done ? '<span class="done-tag">✓ Đã tải</span>' : '<input type="checkbox" data-i="' + i + '">') +
      (e.vip ? '<span class="vip-tag">Hội viên</span>' : '') +
      '<div class="ep-body"><span class="ep-title">' + esc(e.title) + '</span><span class="ep-dur">' + fmtDur(e.duration) + '</span></div></div>';
  }).join('');
  const updateSel = () => { $('#series-selected').textContent = 'Đã chọn ' + $$('#series-grid input[type=checkbox]:checked').length + ' tập'; };
  $$('#series-grid input[type=checkbox]').forEach((c) => c.addEventListener('change', updateSel));
  updateSel();
  $('#s-all').addEventListener('click', () => { enqueueEntries(r.entries); });
  $('#s-follow').addEventListener('click', async () => { await window.api.followAuthor({ url: r.url, platform: r.platform, name: r.channelTitle }); toast('Đã theo dõi — vào mục Tác giả để kiểm tra video mới'); });
  $('#series-download-selected').onclick = () => {
    const picked = $$('#series-grid input[type=checkbox]:checked').map((c) => r.entries[+c.dataset.i]);
    if (!picked.length) return toast('Chưa chọn tập nào');
    enqueueEntries(picked);
  };
}
function enqueueEntries(entries) {
  const items = entries.map((e) => ({ url: e.url, platform: currentSeries.platform, title: e.title, thumbnail: e.thumbnail, quality: S.settings.quality || 1080, seriesId: currentSeries.url, id: currentSeries.platform + '-' + e.id }));
  window.api.enqueueMany(items);
  toast('Đã thêm ' + items.length + ' tập vào hàng đợi'); showView('queue');
}
$('#series-back').addEventListener('click', () => showView('home'));

// ---------- Render chính ----------
function render() {
  // badge hàng đợi
  const active = S.queue.filter((j) => j.status === 'queued' || j.status === 'downloading').length;
  $('#queue-badge').textContent = active; $('#queue-badge').classList.toggle('hidden', !active);

  // Trang chủ: bộ đã kéo (nhóm library theo seriesId)
  const seriesMap = new Map();
  for (const it of S.library) if (it.seriesId) { if (!seriesMap.has(it.seriesId)) seriesMap.set(it.seriesId, []); seriesMap.get(it.seriesId).push(it); }
  $('#home-series').innerHTML = seriesMap.size ? [...seriesMap.entries()].map(([sid, items]) =>
    '<div class="poster-card" data-sid="' + esc(sid) + '"><img src="' + esc(items[0].thumbnail || '') + '" alt=""><div class="p-title">' + esc(items[0].title) + '</div><div class="p-meta">' + items.length + ' tập đã tải</div></div>').join('')
    : '<p class="empty">Chưa có bộ nào. Dán link 1 kênh Bilibili hoặc 1 bộ sưu tập ở ô trên để kéo cả bộ về.</p>';
  $$('#home-series .poster-card').forEach((c) => c.addEventListener('click', async () => {
    try { const r = await window.api.probeLink(c.dataset.sid); if (r.kind === 'channel') openSeries(r); } catch (e) { toast(e.message); }
  }));

  $('#home-authors').innerHTML = S.authors.length ? S.authors.map((a) =>
    '<div class="author-chip" data-view-go="authors"><div class="a-name">' + esc(a.name) + '</div><div class="a-meta">' + platName(a.platform) + ' · ' + (a.entries ? a.entries.length : 0) + ' video đã biết</div></div>').join('')
    : '<p class="empty">Chưa theo dõi tác giả nào.</p>';
  $$('#home-authors .author-chip').forEach((c) => c.addEventListener('click', () => showView('authors')));

  const dl = S.queue.filter((j) => j.status === 'downloading');
  $('#home-downloading').innerHTML = dl.length ? dl.map((j) =>
    '<div class="dl-row"><div>' + esc(j.title) + '</div><div class="progress"><div style="width:' + (j.percent || 0) + '%"></div></div><div class="muted small">' + (j.percent || 0) + '% · ' + esc(j.speed || '') + (j.eta ? ' · còn ' + esc(j.eta) : '') + '</div></div>').join('')
    : '<p class="empty">Không có tải nào đang chạy.</p>';

  // Thư viện
  const q = ($('#library-search').value || '').toLowerCase();
  const lib = S.library.filter((x) => !q || (x.title || '').toLowerCase().includes(q));
  $('#library-grid').innerHTML = lib.length ? lib.map((x) =>
    '<div class="lib-card">' + ((x.thumbUrl || x.thumbnail) ? '<img src="' + esc(x.thumbUrl || x.thumbnail) + '" alt="">' : '<div class="lib-ph">▶</div>') + '<div class="l-body"><div class="l-title">' + esc(x.title) + '</div><div class="muted small">' + platName(x.platform) + ' · ' + new Date(x.downloadedAt).toLocaleDateString('vi-VN') + '</div>' +
    (x.suspect ? '<div class="small" style="color:#e5484d">⚠ Nghi lỗi hình (đen/xám) — nên tải lại bằng đường khác</div>' : '') +
    '<div class="l-actions"><button class="btn-quiet" data-open="' + esc(x.file) + '">Mở thư mục</button><button class="btn-quiet" data-del="' + esc(x.file) + '">Xoá khỏi thư viện</button></div></div></div>').join('')
    : '<p class="empty">Thư viện trống.</p>';
  $$('#library-grid [data-open]').forEach((b) => b.addEventListener('click', () => window.api.openFile(b.dataset.open)));
  $$('#library-grid [data-del]').forEach((b) => b.addEventListener('click', () => window.api.removeLibrary(b.dataset.del)));

  // Tác giả
  $('#authors-list').innerHTML = S.authors.length ? S.authors.map((a) =>
    '<div class="author-row-item"><div style="flex:1"><div style="font-weight:600">' + esc(a.name) + '</div><div class="muted small">' + platName(a.platform) + ' · ' + esc(a.url) + (a.lastCheck ? ' · kiểm tra lần cuối ' + new Date(a.lastCheck).toLocaleString('vi-VN') : '') + '</div></div>' +
    (a.platform === 'facebook'
      ? '<button class="btn-quiet" data-profile="' + a.id + '">Profile</button>'
      : '<button class="btn-quiet" data-check="' + a.id + '">Kiểm tra video mới</button>') +
    '<button class="btn-quiet" data-unfollow="' + a.id + '">Bỏ theo dõi</button></div>').join('')
    : '<p class="empty">Chưa theo dõi ai. Mở 1 kênh/bộ rồi bấm "Theo dõi tác giả này".</p>';
  $$('#authors-list [data-profile]').forEach((b) => b.addEventListener('click', () => { const a = S.authors.find((x) => x.id === b.dataset.profile); if (a) openProfile(a); }));
  $$('#authors-list [data-check]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true; b.textContent = 'Đang kiểm tra...';
    try { const r = await window.api.refreshAuthor(b.dataset.check); toast(r.fresh.length ? 'Có ' + r.fresh.length + ' video mới — đã tự thêm vào hàng đợi' : 'Chưa có video mới'); if (r.fresh.length) { const a = S.authors.find((x) => x.id === b.dataset.check); window.api.enqueueMany(r.fresh.map((e) => ({ url: e.url, platform: a.platform, title: e.title, thumbnail: e.thumbnail, seriesId: a.url, id: a.platform + '-' + e.id }))); } }
    catch (e) { toast(e.message); }
    b.disabled = false; b.textContent = 'Kiểm tra video mới';
  }));
  $$('#authors-list [data-unfollow]').forEach((b) => b.addEventListener('click', () => window.api.unfollowAuthor(b.dataset.unfollow)));

  // Hàng đợi
  const qs = { queued: 'Đang chờ', downloading: 'Đang tải', done: 'Đã xong', error: 'Lỗi', paused: 'Tạm dừng' };
  $('#queue-summary').textContent = S.queue.length ? S.queue.filter((j) => j.status === 'downloading').length + ' đang tải · ' + S.queue.filter((j) => j.status === 'queued').length + ' đang chờ · ' + S.queue.filter((j) => j.status === 'done').length + ' đã xong' : '';
  $('#queue-list').innerHTML = S.queue.length ? S.queue.map((j) =>
    '<div class="queue-row">' + (j.thumbnail ? '<img src="' + esc(j.thumbnail) + '" alt="">' : '') +
    '<div class="q-main"><div class="q-title">' + esc(j.title || j.url) + '</div>' +
    '<div class="progress' + (j.status === 'done' ? ' done' : '') + '"><div style="width:' + (j.percent || 0) + '%"></div></div>' +
    '<div class="muted small">' + (j.percent || 0) + '%' + (j.speed ? ' · ' + esc(j.speed) : '') + (j.eta ? ' · còn ' + esc(j.eta) : '') + (j.error ? ' · <span class="status-err">' + esc(j.error) + '</span>' : '') + '</div></div>' +
    '<span class="plat">' + platName(j.platform) + '</span><span class="muted">' + qs[j.status] + '</span>' +
    (j.status === 'downloading' ? '<button class="btn-quiet" data-pause="' + j.id + '">Tạm dừng</button>' : '') +
    ((j.status === 'paused' || j.status === 'error') ? '<button class="btn-quiet" data-resume="' + j.id + '">Tải tiếp</button>' : '') +
    (j.status === 'done' && j.file ? '<button class="btn-quiet" data-openf="' + esc(j.file) + '">Mở thư mục</button>' : '') +
    '<button class="btn-quiet" data-remove="' + j.id + '">✕</button></div>').join('')
    : '<p class="empty">Hàng đợi trống. Dán link ở Trang chủ để bắt đầu.</p>';
  $$('#queue-list [data-pause]').forEach((b) => b.addEventListener('click', () => window.api.pause(b.dataset.pause)));
  $$('#queue-list [data-resume]').forEach((b) => b.addEventListener('click', () => window.api.resume(b.dataset.resume)));
  $$('#queue-list [data-remove]').forEach((b) => b.addEventListener('click', () => window.api.removeJob(b.dataset.remove)));
  $$('#queue-list [data-openf]').forEach((b) => b.addEventListener('click', () => window.api.openFile(b.dataset.openf)));

  // Lịch sử
  $('#history-list').innerHTML = S.history.length ? S.history.map((h, i) =>
    '<div class="hist-row"><div style="flex:1"><div>' + esc(h.title || h.url) + '</div><div class="muted small">' + platName(h.platform) + ' · ' + new Date(h.downloadedAt).toLocaleString('vi-VN') + (h.error ? ' · <span class="status-err">' + esc(h.error) + '</span>' : '') + '</div></div><span class="' + (h.ok ? 'status-ok' : 'status-err') + '">' + (h.ok ? '✓ Xong' : '✗ Lỗi') + '</span><button class="btn-quiet" data-hdel="' + i + '" title="Xoá dòng này">✕</button></div>').join('')
    : '<p class="empty">Chưa có lịch sử.</p>';
  $$('#history-list [data-hdel]').forEach((b) => b.addEventListener('click', () => window.api.removeHistory(+b.dataset.hdel)));
}

$('#library-search').addEventListener('input', render);
$('#open-dir-btn').addEventListener('click', () => window.api.openDownloadDir());

// ---------- Cài đặt ----------
// Giao diện sáng/tối: áp dụng ngay khi bấm, lưu cùng nút Lưu cài đặt
function applyTheme() {
  const t = S.settings.theme || 'dark';
  const eff = t === 'system' ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : t;
  document.documentElement.dataset.theme = eff;
}
window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if ((S.settings.theme || 'dark') === 'system') applyTheme(); });
function fillSettings() {
  applyTheme();
  $$('#set-theme button').forEach((b) => b.classList.toggle('sel', b.dataset.t === (S.settings.theme || 'dark')));
  $('#set-dir').value = S.settings.downloadDir || '';
  $$('#set-quality button').forEach((b) => b.classList.toggle('sel', +b.dataset.q === (S.settings.quality || 1080)));
  $$('#set-concurrency button').forEach((b) => b.classList.toggle('sel', +b.dataset.c === (S.settings.concurrency || 2)));
}
async function persistSettings() {
  await window.api.saveSettings(S.settings);
  const m = $('#set-msg'); if (m) { m.textContent = 'Đã lưu'; setTimeout(() => { m.textContent = ''; }, 1500); }
}
$$('#set-theme button').forEach((b) => b.addEventListener('click', () => { S.settings.theme = b.dataset.t; fillSettings(); persistSettings(); }));
$$('#set-quality button').forEach((b) => b.addEventListener('click', () => { S.settings.quality = +b.dataset.q; fillSettings(); persistSettings(); }));
$$('#set-concurrency button').forEach((b) => b.addEventListener('click', () => { S.settings.concurrency = +b.dataset.c; fillSettings(); persistSettings(); }));
$('#set-dir-pick').addEventListener('click', async () => { const d = await window.api.pickDir(); if (d) { $('#set-dir').value = d; S.settings.downloadDir = d; persistSettings(); } });
$('#set-guide').addEventListener('click', () => window.api.openGuide());

// ---------- Kho phim bộ Bilibili ----------
let catType = 2, catPage = 1, catHasNext = false;
async function loadCatalog(reset) {
  if (reset) { catPage = 1; $('#catalog-grid').innerHTML = '<p class="empty">Đang tải kho phim...</p>'; }
  try {
    const r = await window.api.catalog(catType, catPage);
    catHasNext = r.hasNext;
    const html = r.items.map((it) =>
      '<div class="poster-card" data-season="' + it.seasonId + '"><img src="' + esc(it.cover) + '" alt=""><div class="p-title">' + esc(it.title) +
      (it.badge ? '<span class="cat-badge">' + esc(it.badge) + '</span>' : '') + '</div><div class="p-meta">' + esc(it.sub) + '</div></div>').join('');
    if (reset) $('#catalog-grid').innerHTML = html || '<p class="empty">Kho trống.</p>';
    else $('#catalog-grid').insertAdjacentHTML('beforeend', html);
    $('#cat-more').classList.toggle('hidden', !catHasNext);
    $$('#catalog-grid [data-season]').forEach((c) => { if (!c._bound) { c._bound = true; c.addEventListener('click', () => openSeason(+c.dataset.season)); } });
  } catch (e) {
    if (reset) $('#catalog-grid').innerHTML = '<p class="empty status-err">Không tải được kho phim: ' + esc(e.message) + '</p>';
  }
}
async function openSeason(seasonId) {
  toast('Đang mở bộ phim...');
  try { openSeries(await window.api.season(seasonId)); }
  catch (e) { toast(e.message); }
}
$$('#cat-tabs button').forEach((b) => b.addEventListener('click', () => { catType = +b.dataset.t; $$('#cat-tabs button').forEach((x) => x.classList.toggle('sel', x === b)); loadCatalog(true); }));
$('#cat-more').addEventListener('click', () => { catPage += 1; loadCatalog(false); });

// ---------- Video đang hot (bấm là tải) ----------
let popPage = 1, popHasNext = false;
function fmtPlay(n) { if (!n) return ''; if (n >= 10000) return (Math.round(n / 1000) / 10) + '万 lượt xem'; return n + ' lượt xem'; }
async function loadPopular(reset) {
  if (reset) { popPage = 1; $('#popular-grid').innerHTML = '<p class="empty">Đang tải video hot...</p>'; }
  try {
    const r = await window.api.popular(popPage);
    popHasNext = r.hasNext;
    const inLib = new Set(S.library.map((x) => x.url));
    const html = r.items.map((v) => {
      const url = 'https://www.bilibili.com/video/' + v.bvid;
      const done = inLib.has(url);
      return '<div class="vid-card" data-bvid="' + v.bvid + '" data-title="' + esc(v.title) + '" data-cover="' + esc(v.cover) + '"><img src="' + esc(v.cover) + '" alt=""><div class="v-title">' + esc(v.title) + '</div>' +
        '<div class="v-meta">' + esc(v.author) + (v.duration ? ' · ' + fmtDur(v.duration) : '') + (v.play ? ' · ' + fmtPlay(v.play) : '') + (done ? ' · <span class="v-done">✓ Đã tải</span>' : '') + '</div></div>';
    }).join('');
    if (reset) $('#popular-grid').innerHTML = html || '<p class="empty">Không có video.</p>';
    else $('#popular-grid').insertAdjacentHTML('beforeend', html);
    $('#pop-more').classList.toggle('hidden', !popHasNext);
    $$('#popular-grid [data-bvid]').forEach((c) => { if (!c._bound) { c._bound = true; c.addEventListener('click', () => {
      const url = 'https://www.bilibili.com/video/' + c.dataset.bvid;
      window.api.enqueue({ url, platform: 'bilibili', title: c.dataset.title, thumbnail: c.dataset.cover, quality: S.settings.quality || 1080, id: 'bilibili-' + c.dataset.bvid });
      toast('Đã thêm vào hàng đợi tải: ' + c.dataset.title);
    }); } });
  } catch (e) {
    if (reset) $('#popular-grid').innerHTML = '<p class="empty status-err">Không tải được video hot: ' + esc(e.message) + '</p>';
  }
}
$('#pop-more').addEventListener('click', () => { popPage += 1; loadPopular(false); });

// ---------- Trình duyệt nhúng ----------
const wv = $('#guest-webview');
let bwUrl = 'https://www.douyin.com/';
function bwSync() {
  try {
    bwUrl = wv.getURL(); $('#bw-url').value = bwUrl;
    // Đánh dấu nút trang đang mở (không là các nút xám như nhau, không biết đang ở đâu)
    let host = ''; try { host = new URL(bwUrl).hostname; } catch (_) {}
    $$('#view-browser [data-site]').forEach((b) => {
      let bh = ''; try { bh = new URL(b.dataset.site).hostname.replace(/^www\./, ''); } catch (_) {}
      const cur = host.replace(/^www\./, '');
      b.classList.toggle('sel', !!bh && (cur === bh || cur.endsWith('.' + bh) || (bh === 'xiaohongshu.com' && cur === 'rednote.com')));
    });
  } catch (_) {}
}
wv.addEventListener('did-navigate', bwSync);
wv.addEventListener('did-navigate-in-page', bwSync);
wv.addEventListener('did-finish-load', bwSync);
$$('#view-browser [data-site]').forEach((b) => b.addEventListener('click', () => { wv.loadURL(b.dataset.site); }));
$('#bw-back').addEventListener('click', () => { if (wv.canGoBack()) wv.goBack(); });
$('#bw-fwd').addEventListener('click', () => { if (wv.canGoForward()) wv.goForward(); });
$('#bw-reload').addEventListener('click', () => wv.reload());
function bwGo() { let u = $('#bw-url').value.trim(); if (!u) return; if (!/^https?:\/\//.test(u)) u = 'https://' + u; wv.loadURL(u); }
function bwOpen(u) { $('#bw-url').value = u; wv.loadURL(u); }
$('#bw-go').addEventListener('click', bwGo);
$('#bw-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') bwGo(); });
$('#bw-grab').addEventListener('click', async () => {
  bwSync();
  const btn = $('#bw-grab'); btn.disabled = true; btn.textContent = 'Đang phân tích...';
  $('#browse-result').innerHTML = '';
  try {
    const r = await window.api.browseGrab(bwUrl);
    probeQuality = S.settings.quality || 1080;
    $('#browse-result').innerHTML =
      '<div class="probe-card">' + (r.thumbnail ? '<img src="' + esc(r.thumbnail) + '" alt="">' : '<img alt="">') +
      '<div><div class="t">' + esc(r.title) + '</div>' +
      '<div class="muted">' + esc(r.uploader || '') + (r.duration ? ' · ' + fmtDur(r.duration) : '') + ' · <span class="plat">' + esc(r.platformName) + '</span> · dùng cookie khách của phiên lướt</div>' +
      '<div class="quality-row"><button class="btn-primary" id="bg-download">↓ Tải ngay</button>' +
      '<button class="btn-quiet" id="bg-close">Đóng</button></div></div></div>';
    $('#bg-download').addEventListener('click', () => { enqueueVideo(r, false); toast('Đã thêm vào hàng đợi tải'); $('#browse-result').innerHTML = ''; showView('queue'); });
    $('#bg-close').addEventListener('click', () => { $('#browse-result').innerHTML = ''; });
  } catch (e) {
    // Trang tập Hongguo bị mã hoá chống tải: đừng phí công bắt luồng web (file trên
    // CDN web là bản mã hoá CENC, tải thẳng ra hình rác) — tải qua kênh app + giải mã.
    const hgM = /hongguoduanju\.com\/player\/(\d{10,})\/(v[01]_[A-Za-z0-9_-]+)/.exec(bwUrl);
    if (hgM) {
      try {
        const d = await window.api.hongguoSeries(hgM[1]);
        if (d && d.protected) {
          const ep = (d.episodes || []).find((x) => x.vid === hgM[2]);
          $('#browse-result').innerHTML =
            '<div class="probe-card"><div><div class="t">' + esc(d.title) + (ep ? ' — ' + esc(ep.title) : '') + '</div>' +
            '<div class="muted">Tập này bị Hongguo <b>mã hoá chống tải</b> trên web. VidHoa tải qua <b>kênh app bằng thiết bị khách</b> và tự giải mã — hình sạch như trong app.</div>' +
            '<div class="quality-row"><button class="btn-primary" id="bg-record">↓ Tải tập này</button>' +
            '<button class="btn-quiet" id="bg-close3">Đóng</button></div></div></div>';
          $('#bg-record').addEventListener('click', () => { $('#browse-result').innerHTML = ''; if (ep) hgDownloadEpisode(hgM[1], ep, d.title, d.cover, false, true); else toast('Không thấy tập này trong danh sách tập mở của bộ'); });
          $('#bg-close3').addEventListener('click', () => { $('#browse-result').innerHTML = ''; });
          return;
        }
      } catch (_) {}
    }
    // Nước 2: yt-dlp không bóc được → bắt trực tiếp file video đang phát trong trang (CDN của chính trang đó)
    // LƯU Ý: player Douyin phát qua blob: (MSE) — phải LỌC BỎ blob:, chỉ lấy URL CDN https thật từ performance entries / RENDER_DATA
    let cap = { urls: [], title: '' };
    try {
      cap = await wv.executeJavaScript(`(() => {
        const cand = new Map(); const push = (u, t) => { if (u && /^https?:\\/\\//.test(u) && (!cand.has(u) || cand.get(u) < t)) cand.set(u, t || 0); };
        const entries = performance.getEntriesByType('resource').filter((en) => /^https?:/.test(en.name));
        entries.filter((en) => /douyinvod|365yg/i.test(en.name)).forEach((en) => push(en.name, en.responseEnd));
        entries.filter((en) => /\\.mp4(\\?|$)/i.test(en.name)).forEach((en) => push(en.name, en.responseEnd));
        entries.filter((en) => /\\.(m3u8|mpd)(\\?|$)/i.test(en.name)).forEach((en) => push(en.name, en.responseEnd));
        entries.filter((en) => /mime_type=video|video\\/tos/i.test(en.name)).forEach((en) => push(en.name, en.responseEnd));
        try { const rd = document.getElementById('RENDER_DATA'); if (rd) { const txt = decodeURIComponent(rd.textContent); (txt.match(/https?:[^"\\\\]+?(?:douyinvod|video\\/tos)[^"\\\\]*/g) || []).forEach((u) => push(u.replace(/\\\\u002F/g, '/'), 0)); } } catch (_) {}
        const urls = [...cand.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0]);
        // Video ĐANG PHÁT thật (feed có nhiều thẻ video, chỉ 1 cái đang chạy) — lấy poster + chú thích quanh nó
        const vids = [...document.querySelectorAll('video')];
        const playing = vids.find((v) => !v.paused && v.currentTime > 0) || vids[0];
        if (playing && playing.currentSrc && /^https?:/.test(playing.currentSrc)) urls.unshift(playing.currentSrc);
        let caption = '';
        if (playing) { let n = playing; for (let i = 0; i < 5 && n && !caption; i++) { n = n.parentElement; if (n) { const c = n.querySelector('[class*="caption"], [class*="desc"], [class*="title"]'); if (c && c.innerText && c.innerText.trim().length > 3) caption = c.innerText.trim(); } } }
        const og = document.querySelector('meta[property="og:title"]'); const desc = document.querySelector('[data-e2e="video-desc"]');
        const ogi = document.querySelector('meta[property="og:image"]');
        return { urls: [...new Set(urls)].slice(0, 5), title: caption || (og && og.content) || (desc && desc.innerText) || document.title, image: (playing && playing.poster) || (ogi && ogi.content) || '' };
      })()`);
    } catch (_) { cap = { urls: [], title: '' }; }
    let srcs = cap.urls || [];
    let grabbedAudio = '';
    const pageHost = (() => { try { return new URL(bwUrl).hostname; } catch (_) { return ''; } })();
    // Hongguo: trang player nạp kèm một luồng rác (giải mã ra hình xám/đen — đã dính thật
    // 28/11). Đường tin cậy duy nhất là tầng mạng + đúng host qznovelvod như nút tải tập
    // trong kho Hongguo vẫn dùng -> bỏ qua candidates từ performance entries.
    if (pageHost.includes('hongguoduanju')) srcs = [];
    if (!srcs.length) {
      // Nước 3: hỏi tầng mạng của phiên lướt — file video vừa phát chắc chắn đã chạy qua đây
      try {
        const net = await window.api.browseMedia();
        const isMedia = (u) => /\.(mp4|m3u8|mpd)(\?|$)/i.test(u);
        if (pageHost.includes('hongguoduanju')) {
          // Dạng 2 của Hongguo: track rời DASH không đuôi — hình media-video-*, tiếng media-audio-*
          const vT = net.find((m) => /\/media-video-/i.test(m.url));
          const aT = net.find((m) => /\/media-audio-/i.test(m.url));
          if (vT) { srcs.push(vT.url); if (aT) grabbedAudio = aT.url; }
          // Ưu tiên file .mp4 nguyên (đơn giản, chắc nhất), sau mới tới luồng playlist m3u8/mpd
          for (const m of net) if (/qznovelvod/i.test(m.url) && /\.mp4(\?|$)/i.test(m.url)) srcs.push(m.url);
          if (srcs.length <= 1 && !vT) for (const m of net) if (/qznovelvod/i.test(m.url) && isMedia(m.url)) srcs.push(m.url);
          srcs = [...new Set(srcs)];
        } else {
          for (const m of net) if (isMedia(m.url)) srcs.push(m.url);
          if (!srcs.length && net.length) srcs.push(net[0].url);
        }
      } catch (_) {}
    }
    if (pageHost.includes('hongguoduanju')) srcs = srcs.filter((u) => !/\/video\/public\//i.test(u)); // bỏ bản xem thử 10 giây
    if (srcs.length) {
      const host = (() => { try { return new URL(bwUrl).hostname; } catch (_) { return ''; } })();
      const isHg = host.includes('hongguoduanju');
      const plat = host.includes('douyin') ? 'douyin' : host.includes('xiaohongshu') ? 'xiaohongshu' : host.includes('kuaishou') ? 'kuaishou' : isHg ? 'hongguo' : 'web';
      const title = (cap.title || wv.getTitle() || 'Video').slice(0, 100);
      $('#browse-result').innerHTML =
        '<div class="probe-card"><img alt=""><div><div class="t">' + esc(title) + '</div>' +
        '<div class="muted">Đã bắt được file video đang phát trong trang (đường dự phòng) · <span class="plat">' + plat + '</span></div>' +
        '<div class="quality-row"><button class="btn-primary" id="bg-download2">↓ Tải ngay</button>' +
        '<button class="btn-quiet" id="bg-close2">Đóng</button></div></div></div>';
      $('#bg-download2').addEventListener('click', () => {
        if (S.library.some((x) => x.directUrl && x.directUrl === srcs[0])) { toast('Video này đã có trong thư viện rồi'); $('#browse-result').innerHTML = ''; return; }
        window.api.enqueue({ url: bwUrl, platform: plat, title, thumbnail: cap.image || '', directUrl: srcs[0], altUrls: srcs.slice(1, 4), audioUrl: grabbedAudio || undefined, minDur: isHg ? 25 : 0, id: plat + '-web' + Date.now() });
        toast('Đã thêm vào hàng đợi tải'); $('#browse-result').innerHTML = ''; showView('queue');
      });
      $('#bg-close2').addEventListener('click', () => { $('#browse-result').innerHTML = ''; });
    } else {
      $('#browse-result').innerHTML = '<p class="empty status-err">Chưa bắt được video ở trang này — hãy để video chạy thêm vài giây rồi bấm lại. Riêng phim Hongguo: tải qua mục "Phim ngắn Hongguo" ở Trang chủ là chắc nhất.</p>';
    }
  } finally { btn.disabled = false; btn.textContent = '⬇ Tải video ở trang này'; }
});

// ---------- Khởi động ----------
window.api.onState((s) => { S = s; render(); });
window.api.getState().then((s) => { S = s; fillSettings(); render(); window.api.ensureEngine().catch(() => {}); });
loadCatalog(true);
loadPopular(true);

// ---------- Nguồn tải (Trang chủ) ----------
$$('#src-grid .src-card').forEach((c) => c.addEventListener('click', () => {
  const v = c.dataset.src;
  if (v === 'catalog') { const el = $('#cat-tabs'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
  if (v === 'hgcat') { const el = $('#hg-section'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
  if (v === 'paste') { const inp = $('#paste-input'); inp.focus(); inp.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  if (v === 'xhs-blocked') { toast('Xiaohongshu hiện chặn khách hoàn toàn (bắt đăng nhập ngay từ máy chủ) — VidHoa bỏ qua nguồn này'); return; }
  if (v.startsWith('web:')) { bwOpen(v.slice(4)); showView('browser'); }
}));
$('#history-clear').addEventListener('click', async () => { await window.api.clearHistory(); toast('Đã xoá toàn bộ lịch sử'); });

// ---------- Tự gạt bỏ hộp bắt đăng nhập (Xiaohongshu / Douyin hay dựng tường đăng nhập khi bấm vào xem) ----------
// Nguyên tắc: KHÔNG đăng nhập gì cả — app tự đóng/ẩn hộp đăng nhập mỗi khi nó hiện, để lướt tiếp như khách.
const NO_LOGIN_JS = `(() => {
  if (window.__vhNoLogin) return; window.__vhNoLogin = true;
  const SEL = '.login-container, .reds-modal, [class*="login-modal"], [class*="LoginModal"], [class*="login-wrap"], #login-panel, .login-panel';
  const kill = () => {
    document.querySelectorAll(SEL).forEach((el) => {
      const closer = el.querySelector('[class*="close"], [class*="Close"], svg, button');
      try { if (closer && el.className.includes('reds-modal')) closer.dispatchEvent(new MouseEvent('click', { bubbles: true })); } catch (_) {}
      el.remove();
    });
    // Mở khoá cuộn trang (hộp đăng nhập hay khoá cuộn)
    if (document.body) document.body.style.setProperty('overflow', 'auto', 'important');
    if (document.documentElement) document.documentElement.style.setProperty('overflow', 'auto', 'important');
  };
  try { new MutationObserver(kill).observe(document.documentElement, { childList: true, subtree: true }); } catch (_) {}
  kill(); setInterval(kill, 1200);
})()`;
const NO_LOGIN_CSS = '.login-container, .reds-modal, [class*="login-modal"], [class*="LoginModal"], #login-panel, .login-panel { display: none !important; }';
function armNoLogin() {
  let host = ''; try { host = new URL(wv.getURL()).hostname; } catch (_) { return; }
  if (!/(xiaohongshu\.com|rednote\.com|douyin\.com)$/.test(host)) return;
  wv.executeJavaScript(NO_LOGIN_JS).catch(() => {});
  wv.insertCSS(NO_LOGIN_CSS).catch(() => {});
}
wv.addEventListener('dom-ready', armNoLogin);
wv.addEventListener('did-finish-load', armNoLogin);

// ---------- Kho phim ngắn Hongguo (dữ liệu từ chính trang web Hongguo, không cần đăng nhập) ----------
async function loadHongguo() {
  try {
    const list = await window.api.hongguoList();
    $('#hg-grid').innerHTML = list.length ? list.map((it) =>
      '<div class="poster-card" data-hg="' + esc(it.id) + '"><img src="' + esc(httpsImg(it.cover)) + '" alt=""><div class="p-title">' + esc(it.title) + '</div><div class="p-meta">Phim ngắn · Hongguo</div></div>').join('')
      : '<p class="empty">Chưa lấy được danh sách Hongguo.</p>';
    $$('#hg-grid [data-hg]').forEach((c) => c.addEventListener('click', () => openHgSeries(c.dataset.hg)));
  } catch (e) { $('#hg-grid').innerHTML = '<p class="empty status-err">Không tải được Hongguo: ' + esc(e.message) + '</p>'; }
}
const hgSleep = (ms) => new Promise((r) => setTimeout(r, ms));
let hgCurrent = null;
async function openHgSeries(id) {
  showView('series');
  $('#series-head').innerHTML = '<p class="empty">Đang mở bộ phim…</p>'; $('#series-grid').innerHTML = '';
  $('#series-list-title').textContent = 'Danh sách tập';
  document.querySelector('.series-foot').style.display = 'none';
  try {
    const d = await window.api.hongguoSeries(id); hgCurrent = d;
    $('#series-head').innerHTML =
      '<div class="series-head">' + (d.cover ? '<img src="' + esc(httpsImg(d.cover)) + '" alt="">' : '') +
      '<div><div class="s-title">' + esc(d.title) + '</div>' +
      '<div class="muted" style="margin:6px 0">Hongguo · Tổng ' + d.total + ' tập · ' + d.episodes.length + ' tập đầu mở miễn phí cho khách' +
      (d.desc ? '<br><span style="display:inline-block;max-width:640px">' + esc(d.desc.slice(0, 160)) + '…</span>' : '') + '</div>' +
      '<div class="quality-row"><button class="btn-primary" id="hg-all">↓ Tải ' + d.episodes.length + ' tập mở</button></div>' +
      (d.protected
        ? '<div class="muted" style="margin-top:6px">Bộ này Hongguo bật <b>mã hoá chống tải</b> trên web — nhưng VidHoa tải qua <b>kênh app bằng thiết bị khách</b> và <b>tự giải mã ngay trong lúc tải</b>, hình sạch như xem trong app Hongguo, không cần tài khoản. Các tập sau tập ' + d.episodes.length + ' bị khoá cho tài khoản app điện thoại.</div>'
        : '<div class="muted" style="margin-top:6px">Cách tải: VidHoa lấy file gốc qua kênh app Hongguo bằng thiết bị khách ẩn danh (không cần tài khoản). Các tập sau tập ' + d.episodes.length + ' bị Hongguo khoá cho tài khoản trong app điện thoại của họ — khách xem web không lấy được.</div>') + '</div></div>';
    $('#series-list-title').textContent = 'Danh sách tập (tổng ' + d.total + ')';
    let html = d.episodes.map((e) =>
      '<div class="ep-card hg-ep" data-n="' + e.n + '">' + (d.cover ? '<img src="' + esc(httpsImg(d.cover)) + '" alt="">' : '<img alt="">') +
      '<span class="done-tag" style="background:var(--accent)">Mở</span>' +
      '<div class="ep-body"><span class="ep-title">' + esc(e.title) + '</span><span class="ep-dur">Bấm để tải</span></div></div>').join('');
    for (let n = d.episodes.length + 1; n <= d.total; n++) {
      html += '<div class="ep-card" style="opacity:.45">' + (d.cover ? '<img src="' + esc(httpsImg(d.cover)) + '" alt="">' : '<img alt="">') +
        '<span class="vip-tag">Khoá</span><div class="ep-body"><span class="ep-title">Tập ' + n + '</span><span class="ep-dur">Cần app Hongguo</span></div></div>';
    }
    $('#series-grid').innerHTML = html;
    $$('#series-grid .hg-ep').forEach((c) => c.addEventListener('click', () => { const ep = d.episodes.find((x) => x.n === +c.dataset.n); if (ep) hgDownloadEpisode(d.id, ep, d.title, d.cover, false, d.protected); }));
    $('#hg-all').addEventListener('click', async () => {
      for (let i = 0; i < d.episodes.length; i++) { toast('Đang lấy tập ' + (i + 1) + '/' + d.episodes.length + '…'); await hgDownloadEpisode(d.id, d.episodes[i], d.title, d.cover, true, d.protected); }
      toast('Đã xử lý xong ' + d.episodes.length + ' tập mở — xem tiến độ ở Hàng đợi'); showView('queue');
    });
  } catch (e) { $('#series-head').innerHTML = '<p class="empty status-err">Không mở được bộ này: ' + esc(e.message) + '</p>'; }
}
function hgPickCands(net) {
  // Bỏ link xem thử 10 giây /video/public/. Luồng của Hongguo có 2 dạng: (1) file .mp4
  // nguyên; (2) DASH track rời — URL KHÔNG đuôi, hình ở ".../media-video-avc1/" và tiếng
  // ở ".../media-audio-und-mp4a/" (đã đo thật 28/11: đều là file mp4/audio hoàn chỉnh,
  // tải về ghép lại bằng ffmpeg). Track hình đặt lên đầu vì đó là luồng đang phát.
  const usable = (net || []).filter((m) => !/\/video\/public\//i.test(m.url));
  const vTrack = usable.find((m) => /\/media-video-/i.test(m.url));
  const aTrack = usable.find((m) => /\/media-audio-/i.test(m.url));
  const mp4s = usable.filter((m) => /qznovelvod|hongguo/i.test(m.url) && /\.mp4(\?|$)/i.test(m.url)).map((m) => m.url);
  const streams = usable.filter((m) => /qznovelvod|hongguo/i.test(m.url) && /\.(m3u8|mpd)(\?|$)/i.test(m.url)).map((m) => m.url);
  const anyOther = usable.filter((m) => /\.(mp4|m3u8|mpd)(\?|$)/i.test(m.url)).map((m) => m.url);
  const list = [...new Set([...(vTrack ? [vTrack.url] : []), ...mp4s, ...streams, ...anyOther])].slice(0, 4);
  return { list, audioUrl: vTrack && aTrack ? aTrack.url : '' };
}
async function hgCollect(playerUrl) {
  // Mở trang xem trong phiên khách rồi CHỜ luồng thật xuất hiện ở tầng mạng (hỏi lại
  // mỗi 2 giây, tối đa ~18 giây) thay vì chờ cứng một mốc — trang chậm cũng không trượt.
  showView('browser'); bwOpen(playerUrl);
  let found = { list: [], audioUrl: '' };
  for (let i = 0; i < 8 && !found.list.length; i++) {
    await hgSleep(i === 0 ? 4000 : 2000);
    try { found = hgPickCands(await window.api.browseMedia()); } catch (_) {}
  }
  return found;
}
async function hgDownloadEpisode(seriesId, ep, seriesTitle, cover, quiet, prot) {
  // Đường chính cho MỌI tập Hongguo: kênh API của app Hongguo bằng thiết bị khách
  // ẩn danh — lấy file gốc kèm khoá mã hoá, main tự giải mã ngay trong lúc tải.
  // Đây là đường duy nhất lấy được hình thật của các bộ bật mã hoá chống tải
  // (protectedPlayback — file CDN là MP4 mã hoá CENC, tải thẳng sẽ ra hình rác);
  // đường bắt luồng trong trình duyệt chỉ còn là dự phòng cho bộ không mã hoá.
  try {
    if (!quiet) toast('Đang lấy luồng ' + ep.title + '…');
    const r = await window.api.hongguoResolve(seriesId, ep.n);
    await window.api.enqueue({ url: ep.playerUrl, platform: 'hongguo', title: seriesTitle + ' — ' + ep.title, thumbnail: cover || '', quality: 1080, directUrl: r.url, audioUrl: r.audioUrl || undefined, decKey: r.decKey || undefined, minDur: 25, id: 'hongguo-' + seriesId + '-' + ep.n });
    toast('Đã thêm ' + ep.title + ' vào hàng đợi tải');
    return true;
  } catch (e) {
    try { window.api.grabLog({ kind: 'hg-api-fail', series: String(seriesId), ep: ep.n, msg: e.message }); } catch (_) {}
    if (prot) { toast('Chưa lấy được ' + ep.title + ': ' + e.message); return false; }
    return hgGrabEpisode(ep, seriesTitle, cover, quiet);
  }
}
async function hgGrabEpisode(ep, seriesTitle, cover, quiet) {
  if (!quiet) toast('Đang mở ' + ep.title + ' — video chạy là app tự bắt luồng tải về');
  const { list: cands, audioUrl } = await hgCollect(ep.playerUrl);
  if (!cands.length) { toast('Chưa bắt được luồng của ' + ep.title + ' — bấm nút phát trên video, chờ vài giây rồi bấm "⬇ Tải video ở trang này"'); return false; }
  await window.api.enqueue({ url: ep.playerUrl, platform: 'hongguo', title: seriesTitle + ' — ' + ep.title, thumbnail: cover || '', quality: 1080, directUrl: cands[0], altUrls: cands.slice(1), audioUrl: audioUrl || undefined, minDur: 25, id: 'hongguo-' + ep.vid });
  toast('Đã thêm ' + ep.title + ' vào hàng đợi tải');
  return true;
}

// ---------- Thu lại từ trình phát (bộ bị mã hoá chống tải) ----------
// File gốc bị xáo trộn nhưng trình phát giải mã và chiếu hình thật — thu lại đúng
// hình đang phát bằng MediaRecorder trong trang xem, file .webm tự tải xuống và được
// main chặn lại, chuyển sang mp4, kiểm chứng rồi đưa vào Thư viện.
function hgRecJs(fname) {
  return `(async () => {
    const v = [...document.querySelectorAll('video')].sort((a, b) => (b.videoWidth * b.videoHeight) - (a.videoWidth * a.videoHeight))[0];
    if (!v) return { err: 'Không thấy trình phát video trong trang' };
    if (!v.captureStream) return { err: 'Trình phát này không cho thu lại' };
    try { v.pause(); v.currentTime = 0; } catch (e) {}
    await new Promise((r) => setTimeout(r, 700));
    const stream = v.captureStream();
    const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((m) => { try { return MediaRecorder.isTypeSupported(m); } catch (e) { return false; } }) || '';
    let rec;
    try { rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 6000000 } : { videoBitsPerSecond: 6000000 }); } catch (e) { return { err: 'Không khởi động được bộ thu: ' + e.message }; }
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const stopped = new Promise((r) => { rec.onstop = r; });
    try { await v.play(); } catch (e) { return { err: 'Không phát được video để thu' }; }
    rec.start(1000);
    const dur = (v.duration && isFinite(v.duration)) ? v.duration : 0;
    await new Promise((res) => {
      let lastT = -1; let still = 0;
      const iv = setInterval(() => {
        if (v.ended || (dur && v.currentTime >= dur - 0.3)) { clearInterval(iv); res(); return; }
        // duration vô hạn (luồng MSE kiểu live): video đứng yên >5 giây sau khi đã chạy = hết
        if (!dur && v.currentTime > 10) { if (Math.abs(v.currentTime - lastT) < 0.05) { still++; if (still >= 10) { clearInterval(iv); res(); } } else still = 0; }
        lastT = v.currentTime;
      }, 500);
      setTimeout(() => { clearInterval(iv); res(); }, ((dur || 240) + 30) * 1000);
    });
    try { rec.stop(); } catch (e) {}
    await stopped;
    const blob = new Blob(chunks, { type: 'video/webm' });
    if (!blob.size) return { err: 'Thu xong nhưng không có dữ liệu' };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '${fname}';
    document.body.appendChild(a); a.click(); a.remove();
    return { ok: true, size: blob.size, dur };
  })()`;
}
async function hgRecordEpisode(ep, seriesTitle, cover, quiet) {
  const wv = $('#wv');
  const log = (kind, data) => { try { window.api.grabLog({ kind, ep: ep.vid, ...(data || {}) }); } catch (_) {} };
  log('rec-start');
  showView('browser'); bwOpen(ep.playerUrl);
  if (!quiet) toast('Đang mở ' + ep.title + ' để thu lại — đừng chuyển trang, xong app tự lưu vào Thư viện');
  // Chờ trang nạp xong và URL đứng yên đã (trang player Hongguo nhảy chuyển hướng
  // liên tục lúc mới mở — tiêm JS vào khung đang bị thay sẽ văng lỗi "frame destroyed").
  for (let i = 0; i < 20; i++) {
    await hgSleep(700);
    let loading = true; try { loading = wv.isLoading(); } catch (_) {}
    if (!loading) break;
  }
  // Chờ trình phát sẵn sàng — dùng ĐÚNG tiêu chí chọn video như đoạn thu (video lớn nhất
  // trong trang), chỉ cần có hình + readyState; không đòi duration hữu hạn (luồng MSE
  // hay báo duration vô hạn khiến bản cũ chờ vô ích rồi bỏ cuộc — đã dính 28/11).
  let ready = false; let diag = null; let lastErr = '';
  for (let i = 0; i < 16 && !ready; i++) {
    await hgSleep(1500);
    try {
      diag = await wv.executeJavaScript(`(() => { const vs = [...document.querySelectorAll('video')]; const v = vs.sort((a, b) => (b.videoWidth * b.videoHeight) - (a.videoWidth * a.videoHeight))[0]; return { count: vs.length, has: !!v, rs: v ? v.readyState : -1, w: v ? v.videoWidth : 0, dur: v ? String(v.duration) : '' }; })()`);
      ready = !!(diag && diag.has && diag.rs >= 2 && diag.w > 0);
    } catch (e) { lastErr = (e && e.message) || String(e); }
    if (i % 4 === 3) { let u = ''; let ld = null; try { u = wv.getURL(); } catch (_) {} try { ld = wv.isLoading(); } catch (_) {} log('rec-diag', { i, diag, lastErr, url: u, loading: ld }); }
  }
  if (!ready) { let u2 = ''; try { u2 = wv.getURL(); } catch (_) {} log('rec-not-ready', { diag, lastErr, url: u2 }); toast('Trình phát chưa sẵn sàng để thu ' + ep.title + ' — mở tập trong Lướt web, cho video chạy rồi thử lại'); return false; }
  log('rec-ready', { diag });
  const safe = (seriesTitle + ' — ' + ep.title).replace(/[\\/:*?"<>|]/g, '').slice(0, 80) || 'Hongguo';
  await window.api.armRecording({ fileName: safe + ' [hongguo-' + ep.vid + '].mp4', title: seriesTitle + ' — ' + ep.title, pageUrl: ep.playerUrl, thumbnail: cover || '' });
  // Thanh trạng thái sống trong lúc thu (toast tắt sau vài giây, nhìn như app chết)
  $('#browse-result').innerHTML = '<p class="empty">⏺ Đang thu ' + esc(ep.title) + ' (thời gian thực) — đừng chuyển trang… <span id="rec-clock"></span></p>';
  const clock = setInterval(async () => {
    try {
      const t = await wv.executeJavaScript(`(() => { const v = [...document.querySelectorAll('video')].sort((a, b) => (b.videoWidth * b.videoHeight) - (a.videoWidth * a.videoHeight))[0]; return v ? { c: Math.floor(v.currentTime || 0), d: isFinite(v.duration) ? Math.floor(v.duration) : 0 } : null; })()`);
      const el = $('#rec-clock');
      if (el && t) el.textContent = 'Đã thu ' + t.c + ' giây' + (t.d ? ' / ' + t.d + ' giây' : '');
    } catch (_) {}
  }, 2000);
  try {
    const r = await wv.executeJavaScript(hgRecJs('vidhoa-rec-' + ep.vid + '.webm'));
    clearInterval(clock);
    $('#browse-result').innerHTML = '';
    log('rec-result', { r });
    if (!r || !r.ok) { toast('Thu không được: ' + ((r && r.err) || 'lỗi lạ')); return false; }
    toast('Đã thu xong ' + ep.title + ' — đang chuyển sang mp4, lát nữa xem ở Thư viện');
    return true;
  } catch (e) { clearInterval(clock); $('#browse-result').innerHTML = ''; log('rec-throw', { msg: e.message }); toast('Thu bị lỗi: ' + e.message); return false; }
}
loadHongguo();

// ---------- Hongguo: tự bỏ qua màn hình chào tải app (che kín trang chủ, rất khó chịu) ----------
const HG_CLEAN_JS = `(() => {
  if (window.__vhHgClean) return; window.__vhHgClean = true;
  const isHome = () => /^\\/(index\\.html)?$/.test(location.pathname);
  // --- Chống lag (chỉ trang chủ): trang này nặng vì (1) mấy lớp nền/trang trí cố định chạy hiệu ứng liên tục,
  // (2) hàng loạt video trong feed tự phát cùng lúc. Tắt lớp trang trí thuần + dừng video tự phát ở trang chủ.
  // Kiểm tra pathname MỖI lần chạy vì web Hongguo chuyển trang kiểu SPA không tải lại — sang trang xem phim
  // là phải dừng tay ngay, không được tạm dừng video đang xem.
  const st = document.createElement('style');
  st.textContent = '[class*="pc-scatter-scene"],[class*="pc-background-strip"]{display:none!important}[class*="pc-hero-"],[class*="pc-scatter-"],[class*="pc-background-"]{animation:none!important;transition:none!important}';
  (document.head || document.documentElement).appendChild(st);
  setInterval(() => {
    if (!isHome()) return;
    document.querySelectorAll('video').forEach((v) => { try { if (!v.paused) v.pause(); v.removeAttribute('autoplay'); v.preload = 'none'; } catch (_) {} });
  }, 1000);
  // --- Nhảy qua intro một phát (intro chạy theo cuộn; đo đúng vị trí lưới phim rồi nhảy tới, 1 lần duy nhất)
  setTimeout(() => {
    try {
      if (!isHome()) return;
      const links = [...document.querySelectorAll('a[href*="/player/"]')];
      let delta = 0;
      for (const a of links) { const r = a.getBoundingClientRect(); if (r.width > 60 && r.top > innerHeight * 1.2) { delta = r.top - 76; break; } }
      if (!delta) delta = innerHeight * 2;
      const scs = [];
      if (document.scrollingElement) scs.push(document.scrollingElement);
      document.querySelectorAll('body *').forEach((el) => { if (el.scrollHeight > el.clientHeight + 80) { const cs = getComputedStyle(el); if (/(auto|scroll)/.test(cs.overflowY)) scs.push(el); } });
      for (const sc of scs) { sc.scrollTop = sc.scrollTop + delta; try { sc.dispatchEvent(new Event('scroll', { bubbles: true })); } catch (_) {} }
    } catch (_) {}
  }, 900);
})()`;
const HG_CLEAN_CSS = '[class*="pc-hero-"] { display: none !important; }';
function armHgClean() {
  let host = ''; try { host = new URL(wv.getURL()).hostname; } catch (_) { return; }
  if (!/hongguoduanju\.com$/.test(host)) return;
  wv.executeJavaScript(HG_CLEAN_JS).catch(() => {});
  wv.insertCSS(HG_CLEAN_CSS).catch(() => {});
}
wv.addEventListener('dom-ready', armHgClean);
wv.addEventListener('did-finish-load', armHgClean);

// ---------- Xiaohongshu/Rednote: bấm vào 1 số video là nó ĐẨY THẲNG sang trang /login ----------
// (không phải hộp thoại nữa). Trang login bị bộ gạt hộp đăng nhập che nội dung nên đen thui và
// kẹt cứng ở đó. Cách xử lý: chặn ngay từ lúc nó định chuyển sang /login, lỡ sang rồi thì quay lại.
wv.addEventListener('will-navigate', (e) => {
  if (/(xiaohongshu\.com|rednote\.com)\/(login|passport)/i.test(e.url)) {
    e.preventDefault();
    toast('Xiaohongshu đòi đăng nhập — app đã chặn, anh cứ lướt tiếp như khách');
  }
});
wv.addEventListener('did-navigate', () => {
  let u = ''; try { u = wv.getURL(); } catch (_) { return; }
  if (/(xiaohongshu\.com|rednote\.com)\/(login|passport)/i.test(u)) {
    if (wv.canGoBack()) wv.goBack(); else wv.loadURL('https://www.xiaohongshu.com/explore');
    toast('Xiaohongshu đòi đăng nhập — app đã quay lại trang lướt');
  }
});

// ---------- Xiaohongshu: đổi cách mở video + nút Phiên khách mới ----------
// Lớp xem nhanh (SPA) của XHS hay đòi đăng nhập; còn TRANG RIÊNG của video (đường link chia sẻ)
// thì khách xem được. App chặn cú bấm ở tầng bắt sự kiện và mở thẳng trang riêng của video.
const XHS_NAV_JS = `(() => {
  if (window.__vhXhsNav) return; window.__vhXhsNav = true;
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    if (/\/(explore|discovery\/item)\/[0-9a-f]{16,}/i.test(a.href)) { e.preventDefault(); e.stopPropagation(); location.href = a.href; }
  }, true);
})()`;
function armXhsNav() {
  let host = ''; try { host = new URL(wv.getURL()).hostname; } catch (_) { return; }
  if (!/(xiaohongshu\.com|rednote\.com)$/.test(host)) return;
  wv.executeJavaScript(XHS_NAV_JS).catch(() => {});
}
wv.addEventListener('dom-ready', armXhsNav);
wv.addEventListener('did-finish-load', armXhsNav);
$('#bw-fresh').addEventListener('click', async () => {
  await window.api.guestReset();
  toast('Đã làm mới phiên khách — đang tải lại trang như khách mới');
  wv.reload();
});

// Tác giả của app — Tiến Thuận (hàng ở cuối Cài đặt + mục Tác giả)
$('#set-author-fb').addEventListener('click', () => window.api.openExternal('https://www.facebook.com/tienthuan.official'));

// ---------- Trang profile tác giả ----------
function openProfile(a) {
  showView('profile');
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === 'authors'));
  const isOwner = /tienthuan\.official/i.test(a.url || '');
  const avatar = isOwner
    ? '<img class="profile-avatar" src="author.jpg" alt="">'
    : '<div class="profile-avatar-fallback">' + esc((a.name || '?').trim().charAt(0).toUpperCase()) + '</div>';
  $('#profile-box').innerHTML =
    '<div class="profile-wrap">' + avatar +
    '<div class="profile-name">' + esc(a.name) + '</div>' +
    '<div class="profile-role">' + (isOwner ? 'Tác giả của VidHoa' : 'Tác giả đang theo dõi') + ' · ' + platName(a.platform) + '</div>' +
    '<div class="profile-actions"><button class="btn-primary" id="pf-open">Mở Facebook bằng trình duyệt ngoài</button></div>' +
    (isOwner ?
    '<div class="profile-card profile-bio"><div class="bio-title">Giới thiệu</div>' +
    '<p>Xin chào, mình là <b>Tiến Thuận</b> — người thiết kế và phát triển VidHoa.</p>' +
    '<p>VidHoa ra đời từ một nhu cầu rất thật: xem và lưu lại những video hay trên các nền tảng Trung Quốc — Douyin, Bilibili, Xiaohongshu, Kuaishou, Hongguo… — mà <b>không cần tài khoản, không cần đăng nhập</b>. Chỉ cần dán link hoặc lướt ngay trong app, bấm một nút là video về máy, nguyên chất lượng.</p>' +
    '<p>Bên cạnh VidHoa, mình còn phát triển VietScan (quét tài liệu, nhận dạng chữ và dịch giấy tờ Việt – Nhật) và <b>VoxStudio</b> — nền tảng <b>lồng tiếng phim, làm video review phim và tạo giọng đọc AI đủ mọi phong cách</b> (xem tại <a class="p-link" id="pf-vox" href="#">voxstudio.vn</a>) — đều theo một triết lý chung: làm app gọn, nhanh, tôn trọng người dùng, không quảng cáo rác, không ép đăng nhập.</p>' +
    '<p>Mọi góp ý, báo lỗi hay đề xuất tính năng mới, cứ nhắn cho mình qua Facebook — mình đọc hết và sửa thật. Cảm ơn bạn đã dùng VidHoa!</p></div>' : '') +
    '<div class="profile-card">' +
    '<div class="profile-row"><span class="p-label">Facebook</span><span class="p-value"><a class="p-link" id="pf-link" href="#">' + esc(a.url) + '</a></span></div>' +
    (isOwner ? '<div class="profile-row"><span class="p-label">Website</span><span class="p-value"><a class="p-link" id="pf-vox2" href="#">VoxStudio · voxstudio.vn</a></span></div>' : '') +
    (isOwner ? '<div class="profile-row"><span class="p-label">Ứng dụng</span><span class="p-value">VidHoa — tải video đa nền tảng Trung Quốc, không cần đăng nhập</span></div>' : '') +
    '<div class="profile-row"><span class="p-label">Theo dõi từ</span><span class="p-value">' + (a.addedAt ? new Date(a.addedAt).toLocaleDateString('vi-VN') : '—') + '</span></div>' +
    '</div></div>';
  $('#pf-open').addEventListener('click', () => window.api.openExternal(a.url));
  const pfLink = $('#pf-link');
  if (pfLink) pfLink.addEventListener('click', (e) => { e.preventDefault(); window.api.openExternal(a.url); });
  const pfVox = $('#pf-vox');
  if (pfVox) pfVox.addEventListener('click', (e) => { e.preventDefault(); window.api.openExternal('https://voxstudio.vn'); });
  const pfVox2 = $('#pf-vox2');
  if (pfVox2) pfVox2.addEventListener('click', (e) => { e.preventDefault(); window.api.openExternal('https://voxstudio.vn'); });
}

// Thẻ tác giả ở Trang chủ: link Facebook mở trình duyệt ngoài, Profile mở trang profile
$('#author-fb-btn').addEventListener('click', () => window.api.openExternal('https://www.facebook.com/tienthuan.official'));
$('#author-profile-btn').addEventListener('click', () => {
  const a = S.authors.find((x) => x.id === 'a-fb-tienthuan') || { name: 'Tiến Thuận', platform: 'facebook', url: 'https://www.facebook.com/tienthuan.official', addedAt: '2026-11-28T10:05:00.000Z' };
  openProfile(a);
});
