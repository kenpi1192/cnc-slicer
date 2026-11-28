// ハイトマップ処理: 工具形状でのダイレート (フラットエンドミルの落下位置), マスク→ポリゴン
import { union, clean } from './geom.js';

export const NEG = -1e9;

export function makeGrid(x0, y0, w, h, res) {
  const nx = Math.max(2, Math.ceil(w / res) + 1), ny = Math.max(2, Math.ceil(h / res) + 1);
  return { x0, y0, res, nx, ny };
}

// フラットエンドミル半径 R の工具中心が置ける最低 Z = 半径 R の円内の最大高さ
export function dilateDisk(h, grid, R) {
  const { nx, ny, res } = grid;
  const rc = Math.max(0, R / res);
  const ri = Math.floor(rc);
  const out = new Float32Array(nx * ny).fill(NEG);
  const tmp = new Float32Array(nx);
  const src = new Float32Array(h.length);
  for (let i = 0; i < h.length; i++) src[i] = h[i] === -Infinity ? NEG : h[i];
  for (let dy = -ri; dy <= ri; dy++) {
    const half = Math.floor(Math.sqrt(Math.max(0, rc * rc - dy * dy)));
    for (let y = 0; y < ny; y++) {
      const sy = y + dy;
      if (sy < 0 || sy >= ny) continue;
      slidingMax(src, sy * nx, nx, half, tmp);
      const o = y * nx;
      for (let x = 0; x < nx; x++) if (tmp[x] > out[o + x]) out[o + x] = tmp[x];
    }
  }
  return out;
}

// 1行のスライディング最大値 (窓 [x-half, x+half])  van Herk/Gil-Werman
function slidingMax(src, off, n, half, out) {
  if (half === 0) { for (let x = 0; x < n; x++) out[x] = src[off + x]; return; }
  const w = 2 * half + 1;
  const g = new Float32Array(n), hh = new Float32Array(n);
  for (let s = 0; s < n; s += w) {
    const e = Math.min(n - 1, s + w - 1);
    g[s] = src[off + s];
    for (let i = s + 1; i <= e; i++) g[i] = Math.max(g[i - 1], src[off + i]);
    hh[e] = src[off + e];
    for (let i = e - 1; i >= s; i--) hh[i] = Math.max(hh[i + 1], src[off + i]);
  }
  for (let x = 0; x < n; x++) {
    const a = x - half, b = x + half;
    if (a < 0) out[x] = g[Math.min(n - 1, b)];
    else if (b >= n) out[x] = hh[a];
    else out[x] = Math.max(hh[a], g[b]);
  }
}

// mask(セル) → リージョン (セル中心を頂点とする階段状ポリゴンを結合)
export function maskToRegion(mask, grid) {
  const { nx, ny, res, x0, y0 } = grid;
  const rects = [];
  for (let y = 0; y < ny; y++) {
    let x = 0;
    while (x < nx) {
      if (!mask[y * nx + x]) { x++; continue; }
      let e = x;
      while (e + 1 < nx && mask[y * nx + e + 1]) e++;
      const X0 = x0 + (x - 0.5) * res, X1 = x0 + (e + 0.5) * res;
      const Y0 = y0 + (y - 0.5) * res, Y1 = y0 + (y + 0.5) * res;
      rects.push([[X0, Y0], [X1, Y0], [X1, Y1], [X0, Y1]]);
      x = e + 1;
    }
  }
  if (!rects.length) return [];
  // 大量の矩形は分割して結合
  let acc = [];
  const B = 400;
  for (let i = 0; i < rects.length; i += B) acc = union(acc, rects.slice(i, i + B));
  return clean(acc, res * 0.6);
}

// リージョン → セルマスク (スキャンライン)
export function regionToMask(loops, grid) {
  const { nx, ny, res, x0, y0 } = grid;
  const mask = new Uint8Array(nx * ny);
  for (let y = 0; y < ny; y++) {
    const Y = y0 + y * res;
    const xs = [];
    for (const l of loops) {
      for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
        const yi = l[i][1], yj = l[j][1];
        if ((yi > Y) !== (yj > Y)) xs.push(l[i][0] + (Y - yi) * (l[j][0] - l[i][0]) / (yj - yi));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const a = Math.max(0, Math.ceil((xs[k] - x0) / res)), b = Math.min(nx - 1, Math.floor((xs[k + 1] - x0) / res));
      for (let x = a; x <= b; x++) mask[y * nx + x] = 1;
    }
  }
  return mask;
}

export function sample(h, grid, X, Y) {
  const { nx, ny, res, x0, y0 } = grid;
  const x = Math.round((X - x0) / res), y = Math.round((Y - y0) / res);
  if (x < 0 || y < 0 || x >= nx || y >= ny) return NEG;
  return h[y * nx + x];
}
