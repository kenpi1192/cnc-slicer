// 素材の削れ方シミュレーション (ハイトマップ方式, フラットエンドミル)
export class StockSim {
  constructor(w, h, t, res, margin = 0) {
    this.res = res;
    this.x0 = -margin; this.y0 = -margin;
    this.nx = Math.ceil((w + 2 * margin) / res) + 1;
    this.ny = Math.ceil((h + 2 * margin) / res) + 1;
    this.w = w; this.h = h; this.t = t;
    this.hm = new Float32Array(this.nx * this.ny);
    this.dirty = null;
    this.reset();
  }
  reset() {
    const { nx, ny, res, x0, y0, w, h, t } = this;
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const X = x0 + x * res, Y = y0 + y * res;
      this.hm[y * nx + x] = (X >= -1e-9 && Y >= -1e-9 && X <= w + 1e-9 && Y <= h + 1e-9) ? t : 0;
    }
    this.dirty = { x0: 0, y0: 0, x1: nx - 1, y1: ny - 1 };
  }
  setTool(diameter) {
    const rc = diameter / 2 / this.res;
    const ri = Math.ceil(rc);
    const offs = [];
    for (let dy = -ri; dy <= ri; dy++) {
      const half = Math.floor(Math.sqrt(Math.max(0, rc * rc - dy * dy)) + 1e-9);
      offs.push([dy, half]);
    }
    this.toolRows = offs;
    this.toolR = diameter / 2;
  }
  stamp(X, Y, Z) {
    const { nx, ny, res, x0, y0, hm } = this;
    if (Z >= this.t) return;
    const cx = Math.round((X - x0) / res), cy = Math.round((Y - y0) / res);
    for (const [dy, half] of this.toolRows) {
      const y = cy + dy;
      if (y < 0 || y >= ny) continue;
      const a = Math.max(0, cx - half), b = Math.min(nx - 1, cx + half);
      const o = y * nx;
      for (let x = a; x <= b; x++) if (hm[o + x] > Z) hm[o + x] = Z;
    }
    const ri = this.toolRows.length >> 1;
    const d = this.dirty;
    if (!d) this.dirty = { x0: cx - ri, y0: cy - ri, x1: cx + ri, y1: cy + ri };
    else { d.x0 = Math.min(d.x0, cx - ri); d.y0 = Math.min(d.y0, cy - ri); d.x1 = Math.max(d.x1, cx + ri); d.y1 = Math.max(d.y1, cy + ri); }
  }
  // 1動作 (始点 a → 終点 b) のうち割合 [t0, t1] を削る
  segment(a, b, t0 = 0, t1 = 1) {
    if (Number.isNaN(a.x) || Number.isNaN(b.x)) return;
    if (Math.min(a.z, b.z) >= this.t) return;
    const L = Math.hypot(b.x - a.x, b.y - a.y) * (t1 - t0);
    const step = this.res * 0.5;
    const n = Math.max(1, Math.ceil(L / step));
    for (let i = 0; i <= n; i++) {
      const t = t0 + (t1 - t0) * i / n;
      this.stamp(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
    }
  }
  heightAt(X, Y) {
    const x = Math.round((X - this.x0) / this.res), y = Math.round((Y - this.y0) / this.res);
    if (x < 0 || y < 0 || x >= this.nx || y >= this.ny) return 0;
    return this.hm[y * this.nx + x];
  }
  takeDirty() { const d = this.dirty; this.dirty = null; return d; }
}

export function simulateAll(sim, moves, diameter) {
  sim.setTool(diameter);
  for (let i = 1; i < moves.length; i++) sim.segment(moves[i - 1], moves[i]);
}
