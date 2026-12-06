'use strict';
// ================= 实机视频层：片段预抽成 JPEG 帧序列（render.mjs 菜单 8），渲染每帧前按需异步加载 =================
// project.json 里 clips: { 键名: { file 视频（相对用户工作目录，如 素材/录像.mp4）, ss 起点秒, dur 时长秒, crop [x,y,w,h] 可选 } }
// 场景里用 Clip(t0, 键名, o) 放到画面上；源时间默认从片段起点按 1 倍速走，o.map 可自定义（定格、变速、倒放）
const CLIP_FPS = 30;
const CLIP_USES = [];                              // {key, t0, t1, map}：哪段时间要用哪个片段的哪一帧
const CLIP_CACHE = new Map();                      // 'key/帧号' → {img, p}
const CLIP_CACHE_MAX = 360;

const clipDir = (key) => `${DRAFT}中间文件/clips/${key}/`;         // 当前稿的中间文件（与 render.mjs 的 BUILD_DIR 一致）
function clipIdx(key, st) {
  const c = TL.clips[key];
  return clamp(Math.round(st * CLIP_FPS), 0, Math.round(c.dur * CLIP_FPS) - 1);
}
function loadClipFrame(id) {
  let e = CLIP_CACHE.get(id);
  if (e) { CLIP_CACHE.delete(id); CLIP_CACHE.set(id, e); return e.p; }   // 挪到最新，近似 LRU
  const [key, idx] = id.split('/');
  const img = new Image();
  const p = new Promise((res) => {
    img.onload = () => img.decode().then(res, res);
    img.onerror = () => { MISSING.add('clip:' + id); res(); };
  });
  img.src = clipDir(key) + `f_${String(+idx + 1).padStart(5, '0')}.jpg`;
  e = { img, p };
  CLIP_CACHE.set(id, e);
  while (CLIP_CACHE.size > CLIP_CACHE_MAX) CLIP_CACHE.delete(CLIP_CACHE.keys().next().value);
  return p;
}
// 渲染 t 秒前调用：把这一帧要用的实机帧都加载好，再等场景脚本登记的每帧异步准备（FRAME_PREP）
function prepareFrame(t) {
  const need = [];
  for (const u of CLIP_USES) if (t >= u.t0 - 1e-3 && t <= u.t1 + 1e-3) need.push(loadClipFrame(`${u.key}/${clipIdx(u.key, u.map(t))}`));
  for (const f of FRAME_PREP) need.push(f(t));
  return Promise.all(need);
}
function clipImg(key, st) {
  const e = CLIP_CACHE.get(`${key}/${clipIdx(key, st)}`);
  return e && e.img.complete && e.img.naturalWidth ? e.img : null;
}

// 实机画面元素。o: map(t)→源时间  ss 源起点(秒, 相对片段)  speed  src [x,y,w,h] 源裁切(相对抽出的帧)
//   w h 目标尺寸  r 圆角  filter 调色(canvas filter 字符串，或 (a) => 字符串)  frame(g,a,w,h) 叠加绘制  count:false 不计入实机在屏时长  其余同 el()
function Clip(t0, key, o = {}) {
  const ss = o.ss || 0, sp = o.speed ?? 1;
  const map = o.map || ((t) => ss + (t - t0) * sp);
  const e = el(Object.assign({}, o, {
    t0, x: o.x ?? CX, y: o.y ?? H / 2,
    draw: (g, a) => {
      const im = clipImg(key, map(a.t));
      if (!im) return;
      const s = o.src || [0, 0, im.naturalWidth, im.naturalHeight];
      const w = o.w || s[2], h = o.h || s[3];
      g.save();
      if (o.r !== undefined) { rr(g, -w / 2, -h / 2, w, h, o.r); g.clip(); }
      if (o.filter) g.filter = typeof o.filter === 'function' ? o.filter(a) : o.filter;
      g.drawImage(im, s[0], s[1], s[2], s[3], -w / 2, -h / 2, w, h);
      g.filter = 'none';
      g.restore();
      if (o.frame) o.frame(g, a, w, h);
    },
  }));
  CLIP_USES.push({ key, t0, t1: e.t1, map, count: o.count !== false });
  return e;
}

// ---------- 素材取景：全貌 → 推近到重点（规范/画面质量要求.md「素材」）；源图可以是 IMG 的图或 clipImg 的帧，坐标都是源图像素 ----------
// 取景关键帧 [[t 全片秒, x, y, w, h, 缓动?], ...] → 这一刻的取景框 [x,y,w,h]：中心线性、宽高对数插值（推拉匀速）；两帧同一时刻 = 硬跳
function rectAt(keys, t) {
  const pick = (k) => [k[1], k[2], k[3], k[4]];
  if (t <= keys[0][0]) return pick(keys[0]);
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) {
      const a = keys[i - 1], b = keys[i], u = b[0] > a[0] ? (b[5] || E.ioC)(clamp((t - a[0]) / (b[0] - a[0]))) : 1;
      if (u >= 1) return pick(b);                                        // 到点取原值，免得 exp(log) 带出小数尾巴
      const lg = (p, q) => (p === q ? p : Math.exp(lerp(Math.log(p), Math.log(q), u)));   // 不变的边不走 exp(log)，免得带出小数尾巴
      const w = lg(a[3], b[3]), h = lg(a[4], b[4]);
      const cx = lerp(a[1] + a[3] / 2, b[1] + b[3] / 2, u), cy = lerp(a[2] + a[4] / 2, b[2] + b[4] / 2, u);
      return [cx - w / 2, cy - h / 2, w, h];
    }
  }
  return pick(keys[keys.length - 1]);
}
// 把取景 v 的比例等比装进最大框 B [x,y,w,h]（不变形，刚好放得下）；anchor 'left' 贴左上、'center' 横向居中
function fitBox(B, v, anchor = 'left') {
  const s = Math.min(B[2] / v[2], B[3] / v[3]), w = v[2] * s, h = v[3] * s;
  return [anchor === 'center' ? B[0] + (B[2] - w) / 2 : B[0], B[1], w, h];
}
// 把 im 源图上 v [x,y,w,h] 那一块画进屏幕框 box [x,y,w,h]。o.fit 框按 v 的比例自适应（o.anchor）；o.r 圆角
//   o.hls [{r:[x,y,w,h] 源图坐标, p 刷出进度 0～1, color}] 荧光笔（正片叠底，只刷念到的那几行）；o.masks [[x,y,w,h]] 源图坐标打马赛克（o.cell 格子大小，源图像素）
//   返回 {box, sc 放大倍数, p(sx, sy) 源图坐标 → 屏幕坐标}，给在上面叠画箭头、圈、字用
function drawView(g, im, v, box, o = {}) {
  if (o.fit) box = fitBox(box, v, o.anchor);
  const [bx, by, bw, bh] = box, sc = bw / v[2];
  const p = (sx, sy) => [bx + (sx - v[0]) * sc, by + (sy - v[1]) * sc];
  if (!im) return { box, sc, p };
  if (window.MEASURE) {                                  // 量尺（render.mjs 菜单 3）：这处素材推近到几倍、取的是源图哪一块；源图字高 × 倍数就是屏幕上的字高
    const mt = g.getTransform(), msc = Math.sqrt(Math.abs(mt.a * mt.d - mt.b * mt.c));
    const key = Object.keys(IMG).find(k => IMG[k] === im) || '实机帧';
    window.MEASURE.push({ kind: 'view', key, sc: +(sc * msc).toFixed(2), v: v.map(Math.round), box: box.map(Math.round) });
  }
  g.save();
  if (o.r) { rr(g, bx, by, bw, bh, o.r); g.clip(); } else { g.beginPath(); g.rect(bx, by, bw, bh); g.clip(); }
  g.imageSmoothingQuality = 'high';
  g.drawImage(im, v[0], v[1], v[2], v[3], bx, by, bw, bh);
  for (const hl of o.hls || []) {
    const k = clamp(hl.p ?? 1); if (k <= 0) continue;
    const [x, y] = p(hl.r[0], hl.r[1]), w = hl.r[2] * sc, h = hl.r[3] * sc;
    g.save(); g.globalCompositeOperation = 'multiply'; g.fillStyle = hl.color || '#FFE14D'; g.fillRect(x - 3, y, (w + 6) * k, h); g.restore();
  }
  for (const m of o.masks || []) {                       // 马赛克：先缩小再放大、关掉平滑
    const cell = o.cell || 6, sw = Math.max(1, Math.round(m[2] / cell)), sh = Math.max(1, Math.round(m[3] / cell));
    const [x, y] = p(m[0], m[1]), w = m[2] * sc, h = m[3] * sc;
    const c2 = document.createElement('canvas'); c2.width = sw; c2.height = sh;
    const g2 = c2.getContext('2d'); g2.imageSmoothingEnabled = true; g2.drawImage(im, m[0], m[1], m[2], m[3], 0, 0, sw, sh);
    g.save(); g.imageSmoothingEnabled = false; g.drawImage(c2, 0, 0, sw, sh, x, y, w, h); g.restore();
  }
  g.restore();
  return { box, sc, p };
}

// 实机画面在屏时长（各使用区间取并集，count:false 的不算；cuts 剪掉的段不算）
function clipSeconds(cuts = []) {
  const iv = CLIP_USES.filter(u => u.count).map(u => [u.t0, u.t1]).sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [a, b] of iv) {
    const cur = merged[merged.length - 1];
    if (!cur || a > cur[1]) merged.push([a, b]); else cur[1] = Math.max(cur[1], b);
  }
  let sum = 0;
  for (const [a, b] of merged) {
    sum += b - a;
    for (const [c0, c1] of cuts) sum -= Math.max(0, Math.min(b, c1) - Math.max(a, c0));
  }
  return sum;
}
