// 2D 幾何ユーティリティ (Clipper ラッパー)
// ループ = [[x,y], ...] (閉じた多角形、最後の点は最初の点と重複させない)
// リージョン = ループの配列 (外周 + 穴, 偶奇ルール)
import ClipperLib from 'clipper-lib';

const S = 1000; // 1µm 単位で整数化
const CT = ClipperLib.ClipType, PT = ClipperLib.PolyType, PFT = ClipperLib.PolyFillType;

export function toC(loops) {
  return loops.map(l => l.map(p => ({ X: Math.round(p[0] * S), Y: Math.round(p[1] * S) })));
}
export function fromC(paths) {
  return paths.filter(p => p.length >= 3).map(p => p.map(pt => [pt.X / S, pt.Y / S]));
}

export function signedArea(loop) {
  let a = 0;
  for (let i = 0, n = loop.length; i < n; i++) {
    const p = loop[i], q = loop[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}
export function regionArea(loops) {
  return loops.reduce((s, l) => s + signedArea(l), 0); // 正規化済み (外周 CCW, 穴 CW) を想定
}
export function perimeter(loop, closed = true) {
  let L = 0;
  const n = loop.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const p = loop[i], q = loop[(i + 1) % n];
    L += Math.hypot(q[0] - p[0], q[1] - p[1]);
  }
  return L;
}
export function bbox(loops) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of loops) for (const p of l) {
    if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
  }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}
export const reverse = l => l.slice().reverse();

// 偶奇ルールで正規化 (外周 CCW / 穴 CW, 自己交差解消)
export function normalize(loops, fill = PFT.pftEvenOdd) {
  if (!loops.length) return [];
  const c = new ClipperLib.Clipper();
  c.AddPaths(toC(loops), PT.ptSubject, true);
  const out = new ClipperLib.Paths();
  c.Execute(CT.ctUnion, out, fill, fill);
  return fromC(out);
}

function boolOp(type, a, b) {
  const c = new ClipperLib.Clipper();
  if (a.length) c.AddPaths(toC(a), PT.ptSubject, true);
  if (b.length) c.AddPaths(toC(b), PT.ptClip, true);
  const out = new ClipperLib.Paths();
  c.Execute(type, out, PFT.pftNonZero, PFT.pftNonZero);
  return fromC(out);
}
export const union = (a, b = []) => boolOp(CT.ctUnion, a, b);
export const difference = (a, b) => boolOp(CT.ctDifference, a, b);
export const intersection = (a, b) => boolOp(CT.ctIntersection, a, b);

// オフセット (+ で外側, - で内側)。入力は正規化済みリージョン。
export function offset(loops, d, arcTol = 0.01) {
  if (!loops.length) return [];
  const co = new ClipperLib.ClipperOffset(2, arcTol * S);
  co.AddPaths(toC(loops), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  const out = new ClipperLib.Paths();
  co.Execute(out, d * S);
  return fromC(out);
}

// リージョンを {outer, holes} のピースに分解
export function pieces(loops) {
  if (!loops.length) return [];
  const c = new ClipperLib.Clipper();
  c.AddPaths(toC(loops), PT.ptSubject, true);
  const tree = new ClipperLib.PolyTree();
  c.Execute(CT.ctUnion, tree, PFT.pftEvenOdd, PFT.pftEvenOdd);
  const ex = ClipperLib.JS.PolyTreeToExPolygons(tree);
  return ex.map(e => ({ outer: fromC([e.outer])[0], holes: fromC(e.holes) })).filter(p => p.outer);
}

export function clean(loops, dist = 0.002) {
  const out = ClipperLib.Clipper.CleanPolygons(toC(loops), dist * S);
  return fromC(out);
}

// ほぼ一直線上の点を間引く (閉ループ用 Douglas–Peucker)
export function simplifyLoop(loop, tol = 0.003) {
  const n = loop.length;
  if (n < 5) return loop;
  // 一番遠い2点で分割して開いた折れ線2本として処理
  let far = 0, best = -1;
  for (let i = 1; i < n; i++) {
    const d = (loop[i][0] - loop[0][0]) ** 2 + (loop[i][1] - loop[0][1]) ** 2;
    if (d > best) { best = d; far = i; }
  }
  const a = dp(loop.slice(0, far + 1), tol);
  const b = dp(loop.slice(far).concat([loop[0]]), tol);
  const r = a.slice(0, -1).concat(b.slice(0, -1));
  return r.length >= 3 ? r : loop;
}
export function dp(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let md = -1, mi = -1;
    for (let i = s + 1; i < e; i++) {
      const d = segDist(pts[i], pts[s], pts[e]);
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol) { keep[mi] = 1; stack.push([s, mi], [mi, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}
export function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L2 = dx * dx + dy * dy;
  let t = L2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

// 偶奇ルールの点内判定
export function pointInRegion(x, y, loops) {
  let inside = false;
  for (const l of loops) {
    for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
      const xi = l[i][0], yi = l[i][1], xj = l[j][0], yj = l[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

// 線分がリージョン内に完全に入っているか (サンプリング判定)
export function segmentInside(a, b, loops, step = 0.3) {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(2, Math.ceil(L / step));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    if (!pointInRegion(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, loops)) return false;
  }
  return true;
}

// 円判定: 中心と半径を返す (円でなければ null)
export function detectCircle(loop, tol = 0.02) {
  if (loop.length < 8) return null;
  let cx = 0, cy = 0;
  for (const p of loop) { cx += p[0]; cy += p[1]; }
  cx /= loop.length; cy /= loop.length;
  let rs = 0;
  const ds = loop.map(p => Math.hypot(p[0] - cx, p[1] - cy));
  for (const d of ds) rs += d;
  const r = rs / ds.length;
  for (const d of ds) if (Math.abs(d - r) > Math.max(tol, r * 0.01)) return null;
  return { cx, cy, r };
}

export function circleLoop(cx, cy, r, tol = 0.005) {
  const n = Math.max(16, Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - tol / Math.max(r, 1e-3)))));
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

export function transformLoops(loops, fn) {
  return loops.map(l => l.map(p => fn(p[0], p[1])));
}

// ループの頂点のうち (x,y) に最も近いものを先頭に回転
export function rotateToNearest(loop, x, y) {
  let bi = 0, bd = Infinity;
  for (let i = 0; i < loop.length; i++) {
    const d = (loop[i][0] - x) ** 2 + (loop[i][1] - y) ** 2;
    if (d < bd) { bd = d; bi = i; }
  }
  return bi === 0 ? loop : loop.slice(bi).concat(loop.slice(0, bi));
}

// 角の少ない (なるべく直線の長い) 位置に開始点を置く: 最長辺の中点を挿入して先頭に
export function rotateToLongestEdge(loop) {
  let bi = 0, bl = -1;
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i], q = loop[(i + 1) % loop.length];
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (l > bl) { bl = l; bi = i; }
  }
  const p = loop[bi], q = loop[(bi + 1) % loop.length];
  const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const rest = loop.slice(bi + 1).concat(loop.slice(0, bi + 1));
  return [mid].concat(rest);
}
