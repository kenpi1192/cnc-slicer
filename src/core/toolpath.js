// ツールパス生成の基本部品
// 座標系 (内部): 素材の左下が (0,0)、素材の底面が Z=0、素材上面が Z=T
import { offset, normalize, reverse, segmentInside, simplifyLoop, perimeter, rotateToNearest, pieces, dp } from './geom.js';
import { makeGrid, dilateDisk, maskToRegion, regionToMask, NEG } from './heightmap.js';
import { rasterizeTop } from '../import/stl.js';

const EPS = 1e-6;

export class PathBuilder {
  constructor(ctx) {
    this.ctx = ctx;
    this.moves = [];   // {g:0|1, x,y,z, f, op}
    this.cur = null;
    this.op = 0;
  }
  setOp(i) { this.op = i; }
  _push(g, x, y, z, f) {
    const c = this.cur;
    if (c && Math.abs(c.x - x) < EPS && Math.abs(c.y - y) < EPS && Math.abs(c.z - z) < EPS) return;
    this.moves.push({ g, x, y, z, f: g ? f : 0, op: this.op });
    this.cur = { x, y, z };
  }
  rapid(x, y, z) { this._push(0, x, y, z, 0); }
  feed(x, y, z, f) { this._push(1, x, y, z, f); }
  start() {
    const { safeZ } = this.ctx;
    this.moves.push({ g: 0, x: NaN, y: NaN, z: safeZ, f: 0, op: this.op, startZ: true });
    this.cur = { x: NaN, y: NaN, z: safeZ };
  }
  retract() {
    const c = this.cur;
    if (!c) return;
    if (c.z < this.ctx.retractZ) this.rapid(c.x, c.y, this.ctx.retractZ);
  }
  // XY 移動 (退避→早送り→接近)。approachZ まで早送りで降りる
  travel(x, y, approachZ) {
    const c = this.cur;
    const { retractZ } = this.ctx;
    if (c && Math.abs(c.x - x) < EPS && Math.abs(c.y - y) < EPS) {
      if (c.z > approachZ) this.rapid(x, y, approachZ);
      return;
    }
    this.retract();
    const z = Math.max(this.cur.z, retractZ);
    if (Number.isNaN(this.cur.x)) { this.rapid(x, y, this.cur.z); }
    else this.rapid(x, y, z);
    if (approachZ < this.cur.z) this.rapid(x, y, approachZ);
  }
  plungeTo(z, f) {
    const c = this.cur;
    if (z < c.z - EPS) this.feed(c.x, c.y, z, f);
    else if (z > c.z + EPS) this.rapid(c.x, c.y, z);
  }
}

// skin = { top, doc }: 素材の元の上面から始まるときは 1 パス目だけ skin.doc にする (アルマイト層など)
function skinOf(ctx) { return ctx.cut.skinDoc > 0 ? { top: ctx.stockTop ?? ctx.top, doc: ctx.cut.skinDoc } : null; }

export function depthLevels(zFrom, zTo, doc, skin) {
  const d = zFrom - zTo;
  if (d <= EPS) return [];
  if (skin && skin.doc > 0 && skin.doc < doc && zFrom >= skin.top - 1e-4 && d > skin.doc + EPS) {
    const z1 = zFrom - skin.doc;
    return [z1, ...depthLevels(z1, zTo, doc)];
  }
  const n = Math.max(1, Math.ceil(d / doc - 1e-6));
  const out = [];
  for (let k = 1; k <= n; k++) out.push(zFrom - d * k / n);
  return out;
}

// ---- ループ上の弧長パラメータ ----
function loopCum(loop) {
  const n = loop.length, cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const p = loop[i], q = loop[(i + 1) % n];
    cum[i + 1] = cum[i] + Math.hypot(q[0] - p[0], q[1] - p[1]);
  }
  return cum;
}
function pointAtS(loop, cum, s) {
  const P = cum[cum.length - 1];
  s = ((s % P) + P) % P;
  let lo = 0, hi = loop.length;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
  const p = loop[lo], q = loop[(lo + 1) % loop.length];
  const L = cum[lo + 1] - cum[lo];
  const t = L > 0 ? (s - cum[lo]) / L : 0;
  return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
}
function projectS(loop, cum, x, y) {
  let best = Infinity, bs = 0;
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i], q = loop[(i + 1) % loop.length];
    const dx = q[0] - p[0], dy = q[1] - p[1];
    const L2 = dx * dx + dy * dy;
    let t = L2 > 0 ? ((x - p[0]) * dx + (y - p[1]) * dy) / L2 : 0;
    t = Math.max(0, Math.min(1, t));
    const d = (p[0] + dx * t - x) ** 2 + (p[1] + dy * t - y) ** 2;
    if (d < best) { best = d; bs = cum[i] + Math.sqrt(L2) * t; }
  }
  return bs;
}
// ループを弧長 s の位置から始まるように並べ替え
function rotateToS(loop, s) {
  const cum = loopCum(loop);
  const P = cum[loop.length];
  s = ((s % P) + P) % P;
  let i = 0;
  while (i < loop.length - 1 && cum[i + 1] <= s) i++;
  const pt = pointAtS(loop, cum, s);
  const rest = loop.slice(i + 1).concat(loop.slice(0, i + 1));
  const d0 = Math.hypot(pt[0] - rest[rest.length - 1][0], pt[1] - rest[rest.length - 1][1]);
  if (d0 < 1e-4) return rest.slice(-1).concat(rest.slice(0, -1));
  return [pt].concat(rest);
}

/**
 * 閉ループを1周 (ランプ進入付き) 切削する。
 * o: {zFrom, zTo, ramp(deg), feed, plunge, startS, tabs:[[a,b]...] (弧長), tabZ}
 * 戻り値: 終了位置の弧長
 */
export function cutLoop(pb, loop, o) {
  const cum = loopCum(loop);
  const P = cum[loop.length];
  if (P < 1e-4) return 0;
  const tabs = o.tabs || [];
  const inTab = (s) => {
    const m = ((s % P) + P) % P;
    for (const [a, b] of tabs) if ((a <= b && m > a && m < b) || (a > b && (m > a || m < b))) return true;
    return false;
  };
  const descend = o.zFrom - o.zTo;
  const tanA = Math.tan((o.ramp || 0) * Math.PI / 180);
  const useRamp = o.ramp > 0 && descend > EPS && P >= (o.minRampLoop || 1);
  const s0 = o.startS || 0;
  let L = useRamp ? descend / tanA : 0;
  // 長すぎるランプ (細い溝の周回数が多すぎる) は上限
  if (useRamp && L > P * 20) L = P * 20;
  const zAt = (s) => useRamp ? Math.max(o.zTo, o.zFrom - (s - s0) * descend / L) : o.zTo;
  let s1 = s0 + L + P;
  // 終点がタブ内なら抜けるまで延長
  for (const [a, b] of tabs) {
    if (inTab(s1)) {
      const m = ((s1 % P) + P) % P;
      const add = (b >= m ? b - m : b + P - m) + 0.05;
      s1 += add;
    }
    void a;
  }
  const bps = [s0, s1];
  if (useRamp) bps.push(s0 + L);
  const k0 = Math.floor(s0 / P) - 1, k1 = Math.ceil(s1 / P) + 1;
  for (let k = k0; k <= k1; k++) {
    for (let i = 0; i < loop.length; i++) { const s = k * P + cum[i]; if (s > s0 && s < s1) bps.push(s); }
    for (const [a, b] of tabs) {
      for (const t of [a, b]) { const s = k * P + t; if (s > s0 && s < s1) bps.push(s); }
    }
  }
  bps.sort((a, b) => a - b);
  const start = pointAtS(loop, cum, s0);
  // 開始位置へ
  if (!useRamp && descend > EPS) {
    pb.feed(start[0], start[1], pb.cur.z, o.feed);
    pb.plungeTo(o.zTo, o.plunge);
  }
  for (let i = 0; i + 1 < bps.length; i++) {
    const sa = bps[i], sb = bps[i + 1];
    if (sb - sa < 1e-6) continue;
    let za = zAt(sa), zb = zAt(sb);
    if (tabs.length && inTab((sa + sb) / 2)) { za = Math.max(za, o.tabZ); zb = Math.max(zb, o.tabZ); }
    const pa = pointAtS(loop, cum, sa);
    if (Math.abs(pb.cur.z - za) > EPS) {
      if (za > pb.cur.z) pb.feed(pa[0], pa[1], za, o.plunge);
      else pb.feed(pa[0], pa[1], za, o.plunge);
    }
    const q = pointAtS(loop, cum, sb);
    pb.feed(q[0], q[1], zb, o.feed);
  }
  return s1;
}

// タブの XY 中心を最終輪郭上に配置
export function tabCenters(loop, count, width) {
  const P = perimeter(loop);
  let n = count > 0 ? count : (P < 40 ? 2 : Math.max(3, Math.min(8, Math.round(P / 70))));
  if (P < n * (width * 3)) n = Math.max(1, Math.floor(P / (width * 3)));
  if (n <= 0) return [];
  const cum = loopCum(loop);
  // できるだけ直線部に置く: 候補位置を少しずらしながら、前後 width の範囲が曲がっていない場所を探す
  const out = [];
  for (let i = 0; i < n; i++) {
    let best = null, bestScore = -Infinity;
    for (let j = -6; j <= 6; j++) {
      const s = (i + 0.5) * P / n + j * (P / n) * 0.05;
      const a = pointAtS(loop, cum, s - width), m = pointAtS(loop, cum, s), b = pointAtS(loop, cum, s + width);
      const straight = Math.hypot(b[0] - a[0], b[1] - a[1]) / (2 * width);
      const score = straight - Math.abs(j) * 0.01;
      if (score > bestScore) { bestScore = score; best = m; }
    }
    out.push(best);
  }
  return out;
}

function tabIntervals(loop, centers, w) {
  if (!centers || !centers.length) return [];
  const cum = loopCum(loop);
  const P = cum[loop.length];
  return centers.map(c => {
    const s = projectS(loop, cum, c[0], c[1]);
    return [((s - w / 2) % P + P) % P, ((s + w / 2) % P + P) % P];
  });
}

// タブから一番遠い位置を開始点に
function startAwayFromTabs(loop, tabs) {
  if (!tabs.length) return loop;
  const cum = loopCum(loop);
  const P = cum[loop.length];
  const cs = tabs.map(([a, b]) => { let m = (a + (b >= a ? b : b + P)) / 2; return m % P; }).sort((x, y) => x - y);
  let best = 0, bg = -1;
  for (let i = 0; i < cs.length; i++) {
    const a = cs[i], b = i + 1 < cs.length ? cs[i + 1] : cs[0] + P;
    if (b - a > bg) { bg = b - a; best = (a + b) / 2; }
  }
  return rotateToS(loop, best);
}

function orient(loops, materialInside, ctx) {
  // Clipper の向き: 領域の内側が左。ダウンカット(クライム) = 残す壁が右側
  const climb = ctx.direction !== 'conventional';
  const rev = materialInside ? climb : !climb;
  return rev ? loops.map(reverse) : loops;
}

function approachZ(ctx, z) { return Math.min(ctx.retractZ, z + 0.5); }

// ---- 輪郭加工 (外周/内周) ----
export function profile(pb, ctx, loop, side, zFrom, zTo, opt = {}) {
  const { tool, cut } = ctx;
  const r = tool.diameter / 2;
  const base = normalize([loop]);
  let finishOn = ctx.finishPass && cut.finish > 0;
  let allow = finishOn ? cut.finish : 0;
  const sign = side === 'outside' ? 1 : -1;
  let rough = offset(base, sign * (r + allow)).map(l => simplifyLoop(l, 0.002));
  if (!rough.length && allow > 0) {
    // 仕上げ代を取る余裕がない (工具径とほぼ同じ穴など) → 仕上げ代なしで一発で削る
    allow = 0; finishOn = false;
    rough = offset(base, sign * r).map(l => simplifyLoop(l, 0.002));
  }
  if (!rough.length) {
    ctx.warn(`工具 φ${tool.diameter} が入らない形状があります (${opt.label || ''})`);
    return false;
  }
  rough = orient(rough, side === 'outside', ctx);
  const finalLoops = orient(offset(base, sign * r).map(l => simplifyLoop(l, 0.002)), side === 'outside', ctx);
  const useTabs = opt.tabs && opt.tabs.enabled && zTo < opt.tabs.z - EPS;
  // タブ位置は最終輪郭上で決めて、荒取りにも同じ位置を使う
  const tw = useTabs ? opt.tabs.width + tool.diameter : 0;
  const centersByLoop = finalLoops.map(l => useTabs && l.length ? tabCenters(l, opt.tabs.count, opt.tabs.width + tool.diameter) : []);
  const allCenters = centersByLoop.flat();
  const ramp = ctx.entry === 'ramp' ? cut.rampAngle : 0;
  const cutPasses = (loops, levelsFn, isFinish) => {
    for (let li = 0; li < loops.length; li++) {
      let L = loops[li];
      const c = pb.cur;
      L = rotateToNearest(L, c && !Number.isNaN(c.x) ? c.x : 0, c && !Number.isNaN(c.y) ? c.y : 0);
      const tabs = useTabs ? tabIntervals(L, allCenters, tw) : [];
      L = startAwayFromTabs(L, tabs);
      const tabsR = useTabs ? tabIntervals(L, allCenters, tw) : [];
      pb.travel(L[0][0], L[0][1], approachZ(ctx, zFrom));
      pb.plungeTo(zFrom, cut.plunge);
      let s = 0, zp = zFrom;
      for (const z of levelsFn()) {
        s = cutLoop(pb, L, { zFrom: zp, zTo: z, ramp: isFinish ? 0 : ramp, feed: cut.feed, plunge: cut.plunge, startS: s, tabs: tabsR, tabZ: opt.tabs ? opt.tabs.z : 0, minRampLoop: tool.diameter });
        zp = z;
      }
    }
  };
  cutPasses(rough, () => depthLevels(zFrom, zTo, cut.doc, skinOf(ctx)), false);
  if (finishOn) {
    const fdoc = Math.max(cut.doc, Math.min(tool.diameter, tool.fluteLength - 0.5));
    pb.retract();
    cutPasses(finalLoops, () => depthLevels(zFrom, zTo, fdoc), true);
  }
  pb.retract();
  return true;
}

// ---- 領域の掘り下げ (ポケット / 3D 荒取りの各層) ----
// centerRegion: 工具中心が動いてよい領域 (既に工具半径分オフセット済み)
function clearRings(centerRegion, stepover) {
  const rings = [];
  let cur = centerRegion;
  for (let k = 0; cur.length && k < 3000; k++) {
    rings.push(cur.map(l => simplifyLoop(l, 0.002)).filter(l => l.length >= 3));
    cur = offset(centerRegion, -(k + 1) * stepover);
  }
  return rings;
}

function clearLevel(pb, ctx, rings, linkRegion, zPrev, z, ramp) {
  const { cut, tool } = ctx;
  let first = true;
  for (let k = rings.length - 1; k >= 0; k--) {
    const remaining = rings[k].slice();
    while (remaining.length) {
      // 近い順
      const c = pb.cur;
      let bi = 0, bd = Infinity;
      remaining.forEach((l, i) => { for (const p of l) { const d = (p[0] - c.x) ** 2 + (p[1] - c.y) ** 2; if (d < bd) { bd = d; bi = i; } } });
      let L = remaining.splice(bi, 1)[0];
      L = rotateToNearest(L, c.x, c.y);
      const atDepth = !first && Math.abs(c.z - z) < 1e-4;
      if (atDepth && segmentInside([c.x, c.y], L[0], linkRegion, 0.3)) {
        pb.feed(L[0][0], L[0][1], z, cut.feed);
        cutLoop(pb, L, { zFrom: z, zTo: z, ramp: 0, feed: cut.feed, plunge: cut.plunge });
      } else {
        pb.travel(L[0][0], L[0][1], approachZ(ctx, zPrev));
        pb.plungeTo(zPrev, cut.plunge);
        cutLoop(pb, L, { zFrom: zPrev, zTo: z, ramp, feed: cut.feed, plunge: cut.plunge, minRampLoop: tool.diameter });
      }
      first = false;
    }
  }
}

export function pocket(pb, ctx, region, zFrom, zTo, opt = {}) {
  const { tool, cut } = ctx;
  const r = tool.diameter / 2;
  let finishOn = ctx.finishPass && cut.finish > 0;
  let allow = finishOn ? cut.finish : 0;
  const reg = normalize(region);
  let center = offset(reg, -(r + allow));
  if (!center.length && allow > 0) { allow = 0; finishOn = false; center = offset(reg, -r); }
  if (!center.length) {
    ctx.warn(`工具 φ${tool.diameter} が入らないポケットがあります (${opt.label || ''})`);
    return false;
  }
  const rings = clearRings(center, cut.stepover).map(ring => orient(ring, false, ctx));
  const link = offset(center, 0.02);
  const ramp = ctx.entry === 'ramp' ? cut.rampAngle : 0;
  let zp = zFrom;
  for (const z of depthLevels(zFrom, zTo, cut.doc, skinOf(ctx))) {
    clearLevel(pb, ctx, rings, link, zp, z, ramp);
    zp = z;
  }
  if (finishOn) {
    pb.retract();
    const fin = orient(offset(reg, -r).map(l => simplifyLoop(l, 0.002)), false, ctx);
    const fdoc = Math.max(cut.doc, Math.min(tool.diameter, tool.fluteLength - 0.5));
    for (let L of fin) {
      const c = pb.cur;
      L = rotateToNearest(L, c.x, c.y);
      pb.travel(L[0][0], L[0][1], approachZ(ctx, zFrom));
      pb.plungeTo(zFrom, cut.plunge);
      let zq = zFrom, s = 0;
      for (const z of depthLevels(zFrom, zTo, fdoc)) {
        s = cutLoop(pb, L, { zFrom: zq, zTo: z, ramp: 0, feed: cut.feed, plunge: cut.plunge, startS: s });
        zq = z;
      }
    }
  }
  pb.retract();
  return true;
}

// ---- 穴あけ (ペック) ----
export function drill(pb, ctx, x, y, zFrom, zTo, peck) {
  const { cut } = ctx;
  pb.travel(x, y, approachZ(ctx, zFrom));
  let z = zFrom;
  const p = peck > 0 ? peck : Math.min(ctx.tool.diameter, Math.max(0.5, cut.doc * 2.5));
  const sk = skinOf(ctx);
  let first = !!(sk && zFrom >= sk.top - 1e-4);
  while (z > zTo + EPS) {
    const n = Math.max(zTo, z - (first ? Math.min(p, sk.doc) : p));
    first = false;
    pb.feed(x, y, n, cut.plunge);
    if (n > zTo + EPS) {
      pb.rapid(x, y, approachZ(ctx, zFrom));
      pb.rapid(x, y, n + 0.3);
    }
    z = n;
  }
  pb.retract();
}

// ---- 線上加工 ----
export function engrave(pb, ctx, path, closed, zFrom, zTo) {
  const { cut } = ctx;
  if (closed) {
    let L = rotateToNearest(path, pb.cur.x, pb.cur.y);
    pb.travel(L[0][0], L[0][1], approachZ(ctx, zFrom));
    pb.plungeTo(zFrom, cut.plunge);
    let zp = zFrom, s = 0;
    for (const z of depthLevels(zFrom, zTo, cut.doc, skinOf(ctx))) {
      s = cutLoop(pb, L, { zFrom: zp, zTo: z, ramp: 0, feed: cut.feed, plunge: cut.plunge, startS: s });
      zp = z;
    }
  } else {
    let pts = path;
    const c = pb.cur;
    const d0 = (pts[0][0] - c.x) ** 2 + (pts[0][1] - c.y) ** 2;
    const d1 = (pts[pts.length - 1][0] - c.x) ** 2 + (pts[pts.length - 1][1] - c.y) ** 2;
    if (d1 < d0) pts = pts.slice().reverse();
    pb.travel(pts[0][0], pts[0][1], approachZ(ctx, zFrom));
    for (const z of depthLevels(zFrom, zTo, cut.doc, skinOf(ctx))) {
      pb.plungeTo(z, cut.plunge);
      for (let i = 1; i < pts.length; i++) pb.feed(pts[i][0], pts[i][1], z, cut.feed);
      pts = pts.slice().reverse();
    }
  }
  pb.retract();
}

// ---- 面出し (ジグザグ) ----
export function facing(pb, ctx, W, H, zFrom, zTo) {
  const { tool, cut } = ctx;
  const r = tool.diameter / 2;
  const so = tool.diameter * 0.7;
  const xa = -r - 1, xb = W + r + 1;
  for (const z of depthLevels(zFrom, zTo, cut.doc, skinOf(ctx))) {
    const rows = [];
    for (let y = 0; y < H + so * 0.5; y += so) rows.push(Math.min(y, H));
    if (rows[rows.length - 1] < H) rows.push(H);
    pb.travel(xa, rows[0], approachZ(ctx, zFrom));
    pb.plungeTo(z, cut.plunge);
    rows.forEach((y, i) => {
      const [x0, x1] = i % 2 === 0 ? [xa, xb] : [xb, xa];
      if (i > 0) pb.feed(x0, y, z, cut.feed);
      pb.feed(x1, y, z, cut.feed);
    });
    pb.retract();
  }
}

// ---- 3D ----
export function make3DMaps(part, inst, xf, fillRegion, tool, allow, res) {
  const r = tool.diameter / 2;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of fillRegion) for (const p of l) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  const m = r + allow + res * 3;
  const grid = makeGrid(x0 - m, y0 - m, x1 - x0 + 2 * m, y1 - y0 + 2 * m, res);
  const hm = rasterizeTop(part.tris, grid, xf);
  return { grid, hm };
}

export function rough3d(pb, ctx, maps, fill, top, opt = {}) {
  const { tool, cut } = ctx;
  const r = tool.diameter / 2;
  const allow = cut.finish;
  const { grid, hm } = maps;
  // セル離散化の誤差分 (res*0.75) だけ大きめの工具として計算 → 削り込み防止
  const D = dilateDisk(hm, grid, r + allow + grid.res * 0.75);
  for (let i = 0; i < D.length; i++) if (D[i] > NEG / 2) D[i] += allow;
  const fmask = regionToMask(fill, grid);
  let lowest = Infinity;
  for (let i = 0; i < D.length; i++) if (fmask[i]) lowest = Math.min(lowest, Math.max(D[i], allow));
  if (!Number.isFinite(lowest)) return false;
  const ramp = ctx.entry === 'ramp' ? cut.rampAngle : 0;
  let zp = top;
  const levels = depthLevels(top, lowest, cut.doc, skinOf(ctx));
  const mask = new Uint8Array(D.length);
  for (const z of levels) {
    for (let i = 0; i < D.length; i++) mask[i] = fmask[i] && D[i] <= z + 1e-6 ? 1 : 0;
    let region = maskToRegion(mask, grid);
    region = offset(region, -grid.res * 0.5);
    if (!region.length) { zp = z; continue; }
    const rings = clearRings(region, cut.stepover).map(ring => orient(ring, false, ctx));
    clearLevel(pb, ctx, rings, offset(region, 0.02), zp, z, ramp);
    zp = z;
    if (opt.progress) opt.progress();
  }
  pb.retract();
  return true;
}

export function finish3d(pb, ctx, maps, fill, top, strategy, stepoverPct, stepdown) {
  const { tool, cut } = ctx;
  const r = tool.diameter / 2;
  const { grid, hm } = maps;
  const D = dilateDisk(hm, grid, r + grid.res * 0.75);
  const fmask = regionToMask(fill, grid);
  const { nx, ny, res, x0, y0 } = grid;
  const zOf = (i) => Math.max(D[i] > NEG / 2 ? D[i] : 0, 0);
  if (strategy === 'waterline' || strategy === 'both') {
    const mask = new Uint8Array(D.length);
    let lowest = Infinity;
    for (let i = 0; i < D.length; i++) if (fmask[i]) lowest = Math.min(lowest, zOf(i));
    for (const z of depthLevels(top, Math.max(lowest, 0), Math.max(0.05, stepdown))) {
      for (let i = 0; i < D.length; i++) mask[i] = fmask[i] && D[i] <= z + 1e-6 ? 1 : 0;
      let region = offset(maskToRegion(mask, grid), -res * 0.5);
      const loops = orient(region.map(l => simplifyLoop(l, res * 0.2)), false, ctx);
      for (let L of loops) {
        if (perimeter(L) < tool.diameter) continue;
        L = rotateToNearest(L, pb.cur.x, pb.cur.y);
        pb.travel(L[0][0], L[0][1], approachZ(ctx, Math.min(top, z + cut.doc + cut.finish)));
        pb.plungeTo(z, cut.plunge);
        cutLoop(pb, L, { zFrom: z, zTo: z, ramp: 0, feed: cut.feed, plunge: cut.plunge });
      }
    }
    pb.retract();
  }
  if (strategy === 'parallel' || strategy === 'both') {
    const so = Math.max(res, tool.diameter * stepoverPct / 100);
    const rowStep = Math.max(1, Math.round(so / res));
    let dir = 1;
    for (let y = 0; y < ny; y += rowStep) {
      const runs = [];
      let x = 0;
      while (x < nx) {
        if (!fmask[y * nx + x]) { x++; continue; }
        let e = x;
        while (e + 1 < nx && fmask[y * nx + e + 1]) e++;
        const pts = [];
        for (let k = x; k <= e; k++) pts.push([x0 + k * res, zOf(y * nx + k)]);
        runs.push(dp(pts, 0.004));
        x = e + 1;
      }
      if (dir < 0) { runs.reverse(); runs.forEach(rn => rn.reverse()); }
      const Y = y0 + y * res;
      for (const run of runs) {
        const c = pb.cur;
        const sx = run[0][0], sz = run[0][1];
        const dist = Math.hypot(c.x - sx, c.y - Y);
        if (!Number.isNaN(c.x) && dist < so * 3 && c.z < ctx.retractZ) {
          // 近い次の行へは工具が削り込まない高さで移動
          let zl = Math.max(c.z, sz);
          const n = Math.ceil(dist / res);
          for (let k = 0; k <= n; k++) {
            const px = c.x + (sx - c.x) * k / n, py = c.y + (Y - c.y) * k / n;
            const ix = Math.round((px - x0) / res), iy = Math.round((py - y0) / res);
            if (ix >= 0 && iy >= 0 && ix < nx && iy < ny) zl = Math.max(zl, zOf(iy * nx + ix));
          }
          pb.feed(c.x, c.y, zl, cut.plunge);
          pb.feed(sx, Y, zl, cut.feed);
          pb.feed(sx, Y, sz, cut.plunge);
        } else {
          // 荒取りの段差 (最大 1 切込み分) が残っている可能性があるので余裕を見て降りる
          pb.travel(sx, Y, approachZ(ctx, Math.min(top, sz + cut.doc + cut.finish)));
          pb.plungeTo(sz, cut.plunge);
        }
        for (let k = 1; k < run.length; k++) pb.feed(run[k][0], Y, run[k][1], cut.feed);
      }
      dir = -dir;
    }
    pb.retract();
  }
  return true;
}

export { pieces };
