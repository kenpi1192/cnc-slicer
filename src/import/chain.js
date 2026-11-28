// バラバラの線分・円弧 (折れ線) をつないで閉ループにする
// 入力: [{pts:[[x,y]...], closed:bool, layer}]
// 出力: {closed:[{pts, layer}], open:[{pts, layer}]}

export function chainPaths(items, tol = 0.02) {
  const closed = [], open = [];
  const segs = [];
  for (const it of items) {
    if (!it.pts || it.pts.length < 2) continue;
    if (it.closed || (it.pts.length > 2 && dist(it.pts[0], it.pts[it.pts.length - 1]) < tol)) {
      const pts = dedupe(it.pts, tol / 4);
      if (dist(pts[0], pts[pts.length - 1]) < tol) pts.pop();
      if (pts.length >= 3) closed.push({ pts, layer: it.layer });
      continue;
    }
    segs.push({ pts: it.pts.slice(), layer: it.layer, used: false });
  }
  // 端点をグリッドハッシュ
  const cell = tol * 2;
  const grid = new Map();
  const key = (p) => `${Math.round(p[0] / cell)},${Math.round(p[1] / cell)}`;
  const addEnd = (si, end) => {
    const p = end === 0 ? segs[si].pts[0] : segs[si].pts[segs[si].pts.length - 1];
    const k = key(p);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push({ si, end });
  };
  segs.forEach((_, i) => { addEnd(i, 0); addEnd(i, 1); });
  const findNext = (p, self) => {
    const cx = Math.round(p[0] / cell), cy = Math.round(p[1] / cell);
    let best = null, bd = tol;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const list = grid.get(`${cx + dx},${cy + dy}`);
      if (!list) continue;
      for (const e of list) {
        if (segs[e.si].used || e.si === self) continue;
        const s = segs[e.si];
        const q = e.end === 0 ? s.pts[0] : s.pts[s.pts.length - 1];
        const d = dist(p, q);
        if (d <= bd) { bd = d; best = e; }
      }
    }
    return best;
  };

  for (let i = 0; i < segs.length; i++) {
    if (segs[i].used) continue;
    segs[i].used = true;
    let chain = segs[i].pts.slice();
    const layer = segs[i].layer;
    // 後ろへ伸ばす
    for (;;) {
      const e = findNext(chain[chain.length - 1], -1);
      if (!e) break;
      segs[e.si].used = true;
      const p = e.end === 0 ? segs[e.si].pts : segs[e.si].pts.slice().reverse();
      chain = chain.concat(p.slice(1));
      if (dist(chain[0], chain[chain.length - 1]) < tol) break;
    }
    // 前へ伸ばす
    if (dist(chain[0], chain[chain.length - 1]) >= tol) {
      for (;;) {
        const e = findNext(chain[0], -1);
        if (!e) break;
        segs[e.si].used = true;
        const p = e.end === 1 ? segs[e.si].pts : segs[e.si].pts.slice().reverse();
        chain = p.slice(0, -1).concat(chain);
        if (dist(chain[0], chain[chain.length - 1]) < tol) break;
      }
    }
    if (chain.length > 3 && dist(chain[0], chain[chain.length - 1]) < tol) {
      chain.pop();
      const pts = dedupe(chain, tol / 4);
      if (pts.length >= 3) closed.push({ pts, layer });
    } else {
      open.push({ pts: dedupe(chain, tol / 4), layer });
    }
  }
  return { closed, open };
}

function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
function dedupe(pts, tol) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) if (dist(pts[i], out[out.length - 1]) > tol) out.push(pts[i]);
  return out;
}
