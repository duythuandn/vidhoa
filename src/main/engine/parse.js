'use strict';
// Nhận diện nền tảng + bóc link từ đoạn văn share lộn xộn
const PLATFORMS = [
  { id: 'douyin', name: 'Douyin', hosts: ['douyin.com', 'iesdouyin.com'] },
  { id: 'bilibili', name: 'Bilibili', hosts: ['bilibili.com', 'b23.tv', 'bili2233.cn'] },
  { id: 'xiaohongshu', name: 'Xiaohongshu', hosts: ['xiaohongshu.com', 'xhslink.com', 'xhslink.cn', 'rednote.com'] },
  { id: 'kuaishou', name: 'Kuaishou', hosts: ['kuaishou.com', 'chenzhongtech.com', 'kwai.com'] },
  { id: 'weibo', name: 'Weibo', hosts: ['weibo.com', 'weibo.cn'] },
  { id: 'tiktok', name: 'TikTok', hosts: ['tiktok.com'] },
  { id: 'youtube', name: 'YouTube', hosts: ['youtube.com', 'youtu.be'] },
  { id: 'acfun', name: 'AcFun', hosts: ['acfun.cn'] },
  { id: 'qq', name: 'Tencent Video', hosts: ['v.qq.com'] },
  { id: 'iqiyi', name: 'iQIYI', hosts: ['iqiyi.com'] },
  { id: 'mgtv', name: 'MGTV', hosts: ['mgtv.com'] },
  { id: 'youku', name: 'Youku', hosts: ['youku.com', 'v.youku.com'] },
  { id: 'hongguo', name: 'Hongguo', hosts: ['hongguoduanju.com', 'hongguo.com'] },
  { id: 'facebook', name: 'Facebook', hosts: ['facebook.com', 'fb.watch', 'fb.com'] },
];

function extractUrls(text) {
  if (!text) return [];
  const m = String(text).match(/https?:\/\/[^\s"'<>\]\)]+/g) || [];
  return [...new Set(m.map((u) => u.replace(/[，。；、]+$/, '')))];
}

function detectPlatform(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    for (const p of PLATFORMS) if (p.hosts.some((x) => h === x || h.endsWith('.' + x))) return p;
  } catch (_) {}
  return { id: 'other', name: 'Khác' };
}

function isChannelUrl(url) {
  return /space\.bilibili\.com\/\d+/.test(url) || /bilibili\.com\/\d+\/video/.test(url) ||
    /douyin\.com\/user\//.test(url) || /xiaohongshu\.com\/user\/profile\//.test(url) ||
    /kuaishou\.com\/profile\//.test(url);
}

function bilibiliMid(url) {
  const m = String(url).match(/space\.bilibili\.com\/(\d+)/);
  return m ? m[1] : null;
}

module.exports = { PLATFORMS, extractUrls, detectPlatform, isChannelUrl, bilibiliMid };
