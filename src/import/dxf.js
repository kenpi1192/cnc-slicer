// 最小限の DXF 読み込み (R12〜2018 の ASCII DXF)
// 対応: LINE, ARC, CIRCLE, LWPOLYLINE(bulge), POLYLINE/VERTEX, SPLINE, ELLIPSE, INSERT(ブロック)
import { chainPaths } from './chain.js';

const TOL = 0.005; // 円弧の分割許容差 mm

export function parseDXF(text) {
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    if (Number.isNaN(code)) { i -= 1; continue; }
    pairs.push([code, lines[i + 1].trim()]);
  }
  let unitScale = 1;
  const blocks = {};
  const entities = [];
  let i = 0;
  const units = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 0: 1 };
  while (i < pairs.length) {
    const [c, v] = pairs[i];
    if (c === 0 && v === 'SECTION') {
      const name = pairs[i + 1] && pairs[i + 1][1];
      i += 2;
      if (name === 'HEADER') {
        while (i < pairs.length && !(pairs[i][0] === 0 && pairs[i][1] === 'ENDSEC')) {
          if (pairs[i][0] === 9 && pairs[i][1] === '$INSUNITS') {
            const u = parseInt(pairs[i + 1][1], 10);
            if (units[u] != null) unitScale = units[u];
          }
          i++;
        }
      } else if (name === 'BLOCKS') {
        while (i < pairs.length && !(pairs[i][0] === 0 && pairs[i][1] === 'ENDSEC')) {
          if (pairs[i][0] === 0 && pairs[i][1] === 'BLOCK') {
            const blk = { name: '', base: [0, 0], ents: [] };
            i++;
            while (i < pairs.length && pairs[i][0] !== 0) {
              if (pairs[i][0] === 2) blk.name = pairs[i][1];
              if (pairs[i][0] === 10) blk.base[0] = +pairs[i][1];
              if (pairs[i][0] === 20) blk.base[1] = +pairs[i][1];
              i++;
            }
            i = readEntities(pairs, i, blk.ents, 'ENDBLK');
            blocks[blk.name] = blk;
          } else i++;
        }
      } else if (name === 'ENTITIES') {
        i = readEntities(pairs, i, entities, 'ENDSEC');
      }
    }
    i++;
  }

  const items = [];
  const emit = (ents, xf, depth) => {
    for (const e of ents) {
      if (e.type === 'INSERT') {
        const b = blocks[e.str[2]];
        if (!b || depth > 8) continue;
        const sx = e.num(41, 1), sy = e.num(42, 1), rot = e.num(50, 0) * Math.PI / 180;
        const ix = e.num(10, 0), iy = e.num(20, 0);
        const cr = Math.cos(rot), sr = Math.sin(rot);
        const inner = (x, y) => {
          const lx = (x - b.base[0]) * sx, ly = (y - b.base[1]) * sy;
          return xf(ix + lx * cr - ly * sr, iy + lx * sr + ly * cr);
        };
        emit(b.ents, inner, depth + 1);
        continue;
      }
      const it = entityToPath(e);
      if (!it) continue;
      it.pts = it.pts.map(p => xf(p[0], p[1]));
      items.push(it);
    }
  };
  emit(entities, (x, y) => [x * unitScale, y * unitScale], 0);
  const r = chainPaths(items, 0.02);
  return { ...r, unitScale };
}

function readEntities(pairs, i, out, endTag) {
  while (i < pairs.length) {
    if (pairs[i][0] === 0 && (pairs[i][1] === endTag || pairs[i][1] === 'ENDSEC')) return i;
    if (pairs[i][0] === 0) {
      const type = pairs[i][1];
      const raw = [];
      i++;
      while (i < pairs.length && pairs[i][0] !== 0) { raw.push(pairs[i]); i++; }
      const ent = makeEnt(type, raw);
      if (type === 'POLYLINE') {
        ent.vertices = [];
        while (i < pairs.length && pairs[i][0] === 0 && pairs[i][1] === 'VERTEX') {
          const vr = [];
          i++;
          while (i < pairs.length && pairs[i][0] !== 0) { vr.push(pairs[i]); i++; }
          ent.vertices.push(makeEnt('VERTEX', vr));
        }
        if (i < pairs.length && pairs[i][1] === 'SEQEND') {
          i++;
          while (i < pairs.length && pairs[i][0] !== 0) i++;
        }
      }
      out.push(ent);
    } else i++;
  }
  return i;
}

function makeEnt(type, raw) {
  const str = {};
  for (const [c, v] of raw) if (str[c] == null) str[c] = v;
  return {
    type, raw, str,
    num(c, d) { return str[c] != null ? parseFloat(str[c]) : d; },
    all(c) { return raw.filter(r => r[0] === c).map(r => parseFloat(r[1])); },
  };
}

function arcPts(cx, cy, r, a0, a1) {
  // a0 → a1 を反時計回り (ラジアン)
  while (a1 <= a0) a1 += Math.PI * 2;
  const sweep = a1 - a0;
  const step = 2 * Math.acos(Math.max(-1, 1 - TOL / Math.max(r, 1e-6)));
  const n = Math.max(2, Math.ceil(sweep / Math.max(step, 0.01)));
  const pts = [];
  for (let k = 0; k <= n; k++) {
    const a = a0 + sweep * k / n;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

function bulgePts(p, q, b) {
  if (Math.abs(b) < 1e-9) return [p, q];
  const ang = 4 * Math.atan(b);
  const dx = q[0] - p[0], dy = q[1] - p[1];
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-9) return [p];
  const r = chord / (2 * Math.sin(Math.abs(ang) / 2));
  const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2;
  const h = Math.sqrt(Math.max(0, r * r - (chord / 2) ** 2));
  const nx = -dy / chord, ny = dx / chord;
  const sgn = (b > 0 ? 1 : -1) * (Math.abs(ang) > Math.PI ? -1 : 1);
  const cx = mx + nx * h * sgn, cy = my + ny * h * sgn;
  let a0 = Math.atan2(p[1] - cy, p[0] - cx), a1 = Math.atan2(q[1] - cy, q[0] - cx);
  let pts;
  if (b > 0) pts = arcPts(cx, cy, r, a0, a1);
  else pts = arcPts(cx, cy, r, a1, a0).reverse();
  pts[0] = p; pts[pts.length - 1] = q;
  return pts;
}

function entityToPath(e) {
  const layer = e.str[8] || '0';
  const mirror = e.num(230, 1) < 0; // OCS 押し出し方向 -Z → X 反転
  const fx = (pts) => mirror ? pts.map(p => [-p[0], p[1]]) : pts;
  switch (e.type) {
    case 'LINE':
      return { pts: [[e.num(10, 0), e.num(20, 0)], [e.num(11, 0), e.num(21, 0)]], closed: false, layer };
    case 'CIRCLE': {
      const pts = arcPts(e.num(10, 0), e.num(20, 0), e.num(40, 0), 0, Math.PI * 2);
      pts.pop();
      return { pts: fx(pts), closed: true, layer };
    }
    case 'ARC': {
      const pts = arcPts(e.num(10, 0), e.num(20, 0), e.num(40, 0), e.num(50, 0) * Math.PI / 180, e.num(51, 360) * Math.PI / 180);
      return { pts: fx(pts), closed: false, layer };
    }
    case 'LWPOLYLINE': {
      const xs = [], ys = [], bs = [];
      let cur = -1;
      for (const [c, v] of e.raw) {
        if (c === 10) { xs.push(+v); bs.push(0); cur = xs.length - 1; }
        else if (c === 20) ys[cur] = +v;
        else if (c === 42 && cur >= 0) bs[cur] = +v;
      }
      const closed = (e.num(70, 0) & 1) === 1;
      const vs = xs.map((x, k) => [x, ys[k] || 0]);
      return { pts: fx(polyWithBulge(vs, bs, closed)), closed, layer };
    }
    case 'POLYLINE': {
      const flags = e.num(70, 0);
      if (flags & 16 || flags & 64) return null; // メッシュは非対応
      const vs = [], bs = [];
      for (const v of e.vertices || []) {
        if (v.num(70, 0) & 16) continue; // スプラインのコントロール点
        vs.push([v.num(10, 0), v.num(20, 0)]); bs.push(v.num(42, 0));
      }
      const closed = (flags & 1) === 1;
      return { pts: fx(polyWithBulge(vs, bs, closed)), closed, layer };
    }
    case 'SPLINE': return splinePath(e, layer);
    case 'ELLIPSE': {
      const cx = e.num(10, 0), cy = e.num(20, 0), mx = e.num(11, 1), my = e.num(21, 0);
      const ratio = e.num(40, 1);
      let t0 = e.num(41, 0), t1 = e.num(42, Math.PI * 2);
      while (t1 <= t0) t1 += Math.PI * 2;
      const R = Math.hypot(mx, my);
      const n = Math.max(24, Math.ceil((t1 - t0) / (2 * Math.acos(Math.max(-1, 1 - TOL / Math.max(R, 1e-6))))));
      const pts = [];
      for (let k = 0; k <= n; k++) {
        const t = t0 + (t1 - t0) * k / n;
        const c = Math.cos(t), s = Math.sin(t);
        pts.push([cx + mx * c - my * ratio * s, cy + my * c + mx * ratio * s]);
      }
      const full = Math.abs(t1 - t0 - Math.PI * 2) < 1e-6;
      if (full) pts.pop();
      return { pts: fx(pts), closed: full, layer };
    }
    default: return null;
  }
}

function polyWithBulge(vs, bs, closed) {
  if (vs.length < 2) return vs;
  const out = [vs[0]];
  const n = vs.length;
  const segs = closed ? n : n - 1;
  for (let k = 0; k < segs; k++) {
    const p = vs[k], q = vs[(k + 1) % n];
    const seg = bulgePts(p, q, bs[k] || 0);
    for (let j = 1; j < seg.length; j++) out.push(seg[j]);
  }
  if (closed) out.pop();
  return out;
}

function splinePath(e, layer) {
  const deg = e.num(71, 3);
  const flags = e.num(70, 0);
  const knots = e.all(40);
  const weights = e.all(41);
  const cps = [], fits = [];
  let cur = null;
  for (const [c, v] of e.raw) {
    if (c === 10) { cur = [+v, 0]; cps.push(cur); }
    else if (c === 20 && cur) cur[1] = +v;
    else if (c === 11) { cur = [+v, 0]; fits.push(cur); }
    else if (c === 21 && cur) cur[1] = +v;
  }
  const closed = (flags & 1) === 1;
  if (cps.length < deg + 1 || knots.length < cps.length + deg + 1) {
    if (fits.length >= 2) return { pts: fits, closed, layer };
    return cps.length >= 2 ? { pts: cps, closed, layer } : null;
  }
  const w = weights.length === cps.length ? weights : cps.map(() => 1);
  const t0 = knots[deg], t1 = knots[cps.length];
  // 制御点の総延長から分割数を決める
  let L = 0;
  for (let k = 1; k < cps.length; k++) L += Math.hypot(cps[k][0] - cps[k - 1][0], cps[k][1] - cps[k - 1][1]);
  const n = Math.min(4000, Math.max(16, Math.ceil(L / 0.2)));
  const pts = [];
  for (let k = 0; k <= n; k++) pts.push(deBoor(deg, cps, w, knots, t0 + (t1 - t0) * k / n));
  if (closed) pts.pop();
  return { pts, closed, layer };
}

function deBoor(p, cps, w, U, t) {
  let k = p;
  while (k < cps.length - 1 && t >= U[k + 1]) k++;
  const d = [];
  for (let j = 0; j <= p; j++) {
    const c = cps[j + k - p], ww = w[j + k - p];
    d.push([c[0] * ww, c[1] * ww, ww]);
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = j + k - p;
      const den = U[i + p - r + 1] - U[i];
      const a = den === 0 ? 0 : (t - U[i]) / den;
      for (let m = 0; m < 3; m++) d[j][m] = (1 - a) * d[j - 1][m] + a * d[j][m];
    }
  }
  return [d[p][0] / d[p][2], d[p][1] / d[p][2]];
}
