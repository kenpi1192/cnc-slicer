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
