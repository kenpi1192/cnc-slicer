// STL 読み込み・水平断面スライス・ハイトマップ化

export function parseSTL(buffer) {
  const u8 = new Uint8Array(buffer);
  const dv = new DataView(buffer);
  let isBinary = false;
  if (u8.length >= 84) {
    const n = dv.getUint32(80, true);
    if (84 + n * 50 === u8.length) isBinary = true;
  }
  if (!isBinary) {
    const head = new TextDecoder().decode(u8.subarray(0, Math.min(u8.length, 512)));
    if (!/^\s*solid/.test(head)) isBinary = true;
  }
  let tris;
  if (isBinary) {
    const n = dv.getUint32(80, true);
    tris = new Float32Array(n * 9);
    for (let i = 0; i < n; i++) {
      const o = 84 + i * 50 + 12;
      for (let k = 0; k < 9; k++) tris[i * 9 + k] = dv.getFloat32(o + k * 4, true);
    }
  } else {
    const text = new TextDecoder().decode(u8);
    const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
    const vals = [];
    let m;
    while ((m = re.exec(text))) vals.push(+m[1], +m[2], +m[3]);
    tris = new Float32Array(vals.length - (vals.length % 9));
    tris.set(vals.slice(0, tris.length));
  }
  return normalizeTris(tris);
}

// 最小点を原点に
export function normalizeTris(tris) {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity;
  for (let i = 0; i < tris.length; i += 3) {
    if (tris[i] < x0) x0 = tris[i];
    if (tris[i + 1] < y0) y0 = tris[i + 1];
    if (tris[i + 2] < z0) z0 = tris[i + 2];
  }
  const out = new Float32Array(tris.length);
  for (let i = 0; i < tris.length; i += 3) {
    out[i] = tris[i] - x0; out[i + 1] = tris[i + 1] - y0; out[i + 2] = tris[i + 2] - z0;
  }
  return out;
}

export function trisBounds(tris) {
  const b = { x0: Infinity, y0: Infinity, z0: Infinity, x1: -Infinity, y1: -Infinity, z1: -Infinity };
  for (let i = 0; i < tris.length; i += 3) {
    const x = tris[i], y = tris[i + 1], z = tris[i + 2];
    if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x;
    if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
    if (z < b.z0) b.z0 = z; if (z > b.z1) b.z1 = z;
  }
  return b;
}

// X/Y 軸まわりに 90° 回転 (向き変更)
export function rotateTris(tris, axis) {
  const out = new Float32Array(tris.length);
  for (let i = 0; i < tris.length; i += 3) {
    const x = tris[i], y = tris[i + 1], z = tris[i + 2];
    if (axis === 'x') { out[i] = x; out[i + 1] = -z; out[i + 2] = y; }
    else if (axis === 'y') { out[i] = z; out[i + 1] = y; out[i + 2] = -x; }
    else { out[i] = -y; out[i + 1] = x; out[i + 2] = z; }
  }
  return normalizeTris(out);
}

// 板もの (2.5D) 判定: 面がすべて水平か垂直なら true。水平面の高さ一覧も返す
export function analyzeTris(tris) {
  const levels = [];
  let slanted = 0, areaTotal = 0;
  for (let i = 0; i < tris.length; i += 9) {
    const ax = tris[i + 3] - tris[i], ay = tris[i + 4] - tris[i + 1], az = tris[i + 5] - tris[i + 2];
    const bx = tris[i + 6] - tris[i], by = tris[i + 7] - tris[i + 1], bz = tris[i + 8] - tris[i + 2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-12) continue;
    areaTotal += len;
    const c = Math.abs(nz / len);
    if (c > 0.999) {
      const z = (tris[i + 2] + tris[i + 5] + tris[i + 8]) / 3;
      if (!levels.some(l => Math.abs(l - z) < 0.01)) levels.push(z);
    } else if (c > 0.002) slanted += len;
  }
  levels.sort((a, b) => a - b);
  return { isPlate: slanted / Math.max(areaTotal, 1e-9) < 0.002, levels };
}

// 高さ z の水平断面 → 閉ループ配列
export function sliceAt(tris, z) {
  const segs = [];
  for (let i = 0; i < tris.length; i += 9) {
    const p = [], zs = [tris[i + 2], tris[i + 5], tris[i + 8]];
    if ((zs[0] > z && zs[1] > z && zs[2] > z) || (zs[0] < z && zs[1] < z && zs[2] < z)) continue;
    for (let k = 0; k < 3; k++) {
      const a = k, b = (k + 1) % 3;
      const za = zs[a], zb = zs[b];
      if ((za > z) !== (zb > z)) {
        const t = (z - za) / (zb - za);
        const xa = tris[i + a * 3], ya = tris[i + a * 3 + 1];
        const xb = tris[i + b * 3], yb = tris[i + b * 3 + 1];
        p.push([xa + (xb - xa) * t, ya + (yb - ya) * t]);
      }
    }
    if (p.length === 2) segs.push(p);
  }
  return chainSegments(segs);
}

function chainSegments(segs) {
  const q = 1e-4;
  const key = p => `${Math.round(p[0] / q)},${Math.round(p[1] / q)}`;
  const map = new Map();
  segs.forEach((s, i) => {
    for (const e of [0, 1]) {
      const k = key(s[e]);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push([i, e]);
    }
  });
  const used = new Uint8Array(segs.length);
  const loops = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const loop = [segs[i][0], segs[i][1]];
    const startKey = key(segs[i][0]);
    for (let guard = 0; guard < segs.length; guard++) {
      const k = key(loop[loop.length - 1]);
      if (k === startKey) { loop.pop(); break; }
      const list = map.get(k) || [];
      let next = null;
      for (const [j, e] of list) if (!used[j]) { next = [j, e]; break; }
      if (!next) break;
      used[next[0]] = 1;
      loop.push(segs[next[0]][1 - next[1]]);
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

// 上から見たハイトマップ (各セル中心で一番高い面の Z)。材料なし = -Infinity
// xf: (x,y) => [X,Y] 平面変換 (配置・回転)
export function rasterizeTop(tris, grid, xf) {
  const { nx, ny, res, x0, y0 } = grid;
  const h = new Float32Array(nx * ny).fill(-Infinity);
  const P = new Float64Array(9);
  for (let i = 0; i < tris.length; i += 9) {
    for (let k = 0; k < 3; k++) {
      const [X, Y] = xf(tris[i + k * 3], tris[i + k * 3 + 1]);
      P[k * 3] = (X - x0) / res; P[k * 3 + 1] = (Y - y0) / res; P[k * 3 + 2] = tris[i + k * 3 + 2];
    }
    // 頂点自体も書き込む (薄い壁対策)
    for (let k = 0; k < 3; k++) {
      const cx = Math.round(P[k * 3]), cy = Math.round(P[k * 3 + 1]);
      if (cx >= 0 && cy >= 0 && cx < nx && cy < ny) { const id = cy * nx + cx; if (P[k * 3 + 2] > h[id]) h[id] = P[k * 3 + 2]; }
    }
    const minx = Math.max(0, Math.ceil(Math.min(P[0], P[3], P[6]))), maxx = Math.min(nx - 1, Math.floor(Math.max(P[0], P[3], P[6])));
    const miny = Math.max(0, Math.ceil(Math.min(P[1], P[4], P[7]))), maxy = Math.min(ny - 1, Math.floor(Math.max(P[1], P[4], P[7])));
    if (minx > maxx || miny > maxy) continue;
    const ax = P[0], ay = P[1], bx = P[3], by = P[4], cx = P[6], cy = P[7];
    const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(den) < 1e-12) continue;
    for (let y = miny; y <= maxy; y++) {
      for (let x = minx; x <= maxx; x++) {
        const w0 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / den;
        const w1 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / den;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
        const z = w0 * P[2] + w1 * P[5] + w2 * P[8];
        const id = y * nx + x;
        if (z > h[id]) h[id] = z;
      }
    }
  }
  return h;
}

// ---- 自動配置: 斜めに置かれたモデルを「一番広い平らな面」を下にして寝かせ、XY の向きもそろえる ----
export function autoOrient(tris) {
  const n = tris.length / 9;
  if (!n) return { tris, flipped: false, rotatedZ: 0 };
  // 1) 法線ごとに面積を集計 (同じ向きの面をまとめる)
  const clusters = [];
  for (let i = 0; i < tris.length; i += 9) {
    const ax = tris[i + 3] - tris[i], ay = tris[i + 4] - tris[i + 1], az = tris[i + 5] - tris[i + 2];
    const bx = tris[i + 6] - tris[i], by = tris[i + 7] - tris[i + 1], bz = tris[i + 8] - tris[i + 2];
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-12) continue;
    nx /= len; ny /= len; nz /= len;
    const area = len / 2;
    const d = nx * tris[i] + ny * tris[i + 1] + nz * tris[i + 2];
    let c = clusters.find(k => k.nx * nx + k.ny * ny + k.nz * nz > 0.9995 && Math.abs(k.d - d) < 0.05);
    if (!c) { c = { nx, ny, nz, d, area: 0, sx: 0, sy: 0, sz: 0 }; clusters.push(c); }
    c.area += area;
    c.sx += nx * area; c.sy += ny * area; c.sz += nz * area;
  }
  // 2) モデルの一番外側にある面 (その面を下にしても他の部分が下に出ない) の中で最大のもの
  const cand = clusters.filter(c => {
    let maxD = -Infinity;
    for (let i = 0; i < tris.length; i += 3) maxD = Math.max(maxD, c.nx * tris[i] + c.ny * tris[i + 1] + c.nz * tris[i + 2]);
    return maxD <= c.d + 0.02;
  }).sort((a, b) => b.area - a.area);
  let out = tris;
  let flipped = false;
  // 面積がほぼ同じなら (板の表と裏など) 今すでに下を向いている面を優先
  let best = cand[0];
  if (best) {
    const down = cand.find(c => c.nz < -0.9999 && c.area >= best.area * 0.99);
    if (down) best = down;
  }
  // 3) その面の法線を -Z に向ける (すでに真下を向いていれば何もしない)
  if (best) {
    const L = Math.hypot(best.sx, best.sy, best.sz);
    if (L > 0) { best.nx = best.sx / L; best.ny = best.sy / L; best.nz = best.sz / L; }
  }
  if (best && best.nz > -0.9999999) {
    out = rotateToDown(tris, best.nx, best.ny, best.nz);
    flipped = true;
  }
  // 4) 上から見た外形が最小の箱に収まる角度に Z 回転 (90° 単位以外のズレを直す)
  const ang = minAreaAngle(out);
  if (Math.abs(ang) > 1e-4) out = rotateZ(out, -ang);
  return { tris: normalizeTris(out), flipped, rotatedZ: ang * 180 / Math.PI };
}

function rotateToDown(tris, nx, ny, nz) {
  // n を (0,0,-1) へ回す回転 (Rodrigues)
  const tx = 0, ty = 0, tz = -1;
  let kx = ny * tz - nz * ty, ky = nz * tx - nx * tz, kz = nx * ty - ny * tx;
  const s = Math.hypot(kx, ky, kz), c = nx * tx + ny * ty + nz * tz;
  let R;
  if (s < 1e-9) R = c > 0 ? [1, 0, 0, 0, 1, 0, 0, 0, 1] : [1, 0, 0, 0, -1, 0, 0, 0, -1]; // 真上向き → X 軸まわりに 180°
  else {
    kx /= s; ky /= s; kz /= s;
    const v = 1 - c;
    R = [c + kx * kx * v, kx * ky * v - kz * s, kx * kz * v + ky * s,
      ky * kx * v + kz * s, c + ky * ky * v, ky * kz * v - kx * s,
      kz * kx * v - ky * s, kz * ky * v + kx * s, c + kz * kz * v];
  }
  const out = new Float32Array(tris.length);
  for (let i = 0; i < tris.length; i += 3) {
    const x = tris[i], y = tris[i + 1], z = tris[i + 2];
    out[i] = R[0] * x + R[1] * y + R[2] * z;
    out[i + 1] = R[3] * x + R[4] * y + R[5] * z;
    out[i + 2] = R[6] * x + R[7] * y + R[8] * z;
  }
  return out;
}

function rotateZ(tris, a) {
  const c = Math.cos(a), s = Math.sin(a);
  const out = new Float32Array(tris.length);
  for (let i = 0; i < tris.length; i += 3) {
    out[i] = c * tris[i] - s * tris[i + 1];
    out[i + 1] = s * tris[i] + c * tris[i + 1];
    out[i + 2] = tris[i + 2];
  }
  return out;
}

// 上から見た凸包の辺の向きを試して、外接長方形の面積が最小になる角度 (-45°〜45°)
function minAreaAngle(tris) {
  const seen = new Set(), pts = [];
  for (let i = 0; i < tris.length; i += 3) {
    const k = `${Math.round(tris[i] * 100)},${Math.round(tris[i + 1] * 100)}`;
    if (!seen.has(k)) { seen.add(k); pts.push([tris[i], tris[i + 1]]); }
  }
  const hull = convexHull(pts);
  if (hull.length < 3) return 0;
  const areaAt = (a) => {
    const c = Math.cos(-a), s = Math.sin(-a);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of hull) { const X = c * x - s * y, Y = s * x + c * y; x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y); }
    return (x1 - x0) * (y1 - y0);
  };
  const base = areaAt(0);
  let best = 0, bestA = base;
  for (let i = 0; i < hull.length; i++) {
    const p = hull[i], q = hull[(i + 1) % hull.length];
    let a = Math.atan2(q[1] - p[1], q[0] - p[0]);
    a = ((a % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
    if (a > Math.PI / 4) a -= Math.PI / 2;
    const A = areaAt(a);
    if (A < bestA - 1e-9) { bestA = A; best = a; }
  }
  // ほとんど変わらないなら回さない (元の向きを尊重)
  return bestA < base * 0.995 ? best : 0;
}

function convexHull(pts) {
  pts = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
