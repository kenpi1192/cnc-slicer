import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { partFromSTL, instanceXf } from '../src/core/features.js';
import { normalizeTris } from '../src/import/stl.js';
import { defaultJob } from '../src/core/settings.js';
import { plan } from '../src/core/planner.js';
import { StockSim, simulateAll } from '../src/core/simulate.js';

function trisOf(geoms) {
  const arr = [];
  for (const g of geoms) {
    const ng = g.index ? g.toNonIndexed() : g;
    arr.push(...ng.attributes.position.array);
  }
  return normalizeTris(new Float32Array(arr));
}
function rectShape(w, h, holes = []) {
  const s = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(w, 0), new THREE.Vector2(w, h), new THREE.Vector2(0, h)]);
  for (const hp of holes) s.holes.push(hp);
  return s;
}
function circlePath(cx, cy, r) { const p = new THREE.Path(); p.absarc(cx, cy, r, 0, Math.PI * 2, true); return p; }
function rectPath(x, y, w, h) { return new THREE.Path([new THREE.Vector2(x, y), new THREE.Vector2(x, y + h), new THREE.Vector2(x + w, y + h), new THREE.Vector2(x + w, y)]); }

test('stepped plate STL → pocket + holes', () => {
  const base = new THREE.ExtrudeGeometry(rectShape(40, 30, [circlePath(8, 8, 2.5)]), { depth: 3, bevelEnabled: false, curveSegments: 48 });
  const ring = new THREE.ExtrudeGeometry(rectShape(40, 30, [circlePath(8, 8, 2.5), rectPath(15, 10, 20, 10)]), { depth: 3, bevelEnabled: false, curveSegments: 48 });
  ring.translate(0, 0, 3);
  const tris = trisOf([base, ring]);
  const job = defaultJob();
  job.material = 'mdf';
  const part = partFromSTL('step', tris, job);
  assert.equal(part.kind, 'plate');
  const types = part.features.map(f => f.type).sort();
  console.log(part.features.map(f => `${f.type} ${f.label}`));
  assert.deepEqual(types, ['inside', 'outside', 'pocket']);
  job.stock = { w: 52, h: 42, t: 6 };
  part.instances[0] = { x: 6, y: 6, rot: 0 };
  const r = plan({ job, parts: [part] });
  console.log(r.warnings, r.toolJobs.map(t => [t.tool.name, t.moves.length, t.stats.time.toFixed(1)]));
  const sim = new StockSim(52, 42, 6, 0.1, 3);
  for (const tj of r.toolJobs) simulateAll(sim, tj.moves, tj.tool.diameter);
  // ポケット中央は Z3, 部品の上面は Z6
  assert.ok(Math.abs(sim.heightAt(6 + 25, 6 + 15) - 3) < 1e-3, 'pocket floor ' + sim.heightAt(31, 21));
  assert.ok(Math.abs(sim.heightAt(6 + 5, 6 + 25) - 6) < 1e-3);
  assert.ok(sim.heightAt(6 + 8 + 2.3, 6 + 8) <= 0, 'hole wall cut');
});

test('3D dome STL → rough + finish without gouging', () => {
  const base = new THREE.BoxGeometry(30, 30, 3); base.translate(15, 15, 1.5);
  const dome = new THREE.SphereGeometry(12, 48, 24, 0, Math.PI * 2, 0, Math.PI / 2);
  dome.rotateX(Math.PI / 2); dome.translate(15, 15, 3);
  const tris = trisOf([base, dome]);
  const job = defaultJob();
  job.material = 'mdf';
  const part = partFromSTL('dome', tris, job);
  assert.equal(part.kind, '3d');
  job.stock = { w: 42, h: 42, t: 15 };
  part.instances[0] = { x: 6, y: 6, rot: 0 };
  const t0 = Date.now();
  const r = plan({ job, parts: [part] });
  console.log('plan ms', Date.now() - t0, r.warnings, r.toolJobs.map(t => [t.tool.name, t.moves.length, t.stats.time.toFixed(1)]));
  const sim = new StockSim(42, 42, 15, 0.1, 3);
  for (const tj of r.toolJobs) simulateAll(sim, tj.moves, tj.tool.diameter);
  // ドーム表面を削り込んでいないか
  let gouge = 0, high = 0;
  for (let y = 0; y < sim.ny; y++) for (let x = 0; x < sim.nx; x++) {
    const X = sim.x0 + x * sim.res - 6, Y = sim.y0 + y * sim.res - 6;
    const d = Math.hypot(X - 15, Y - 15);
    if (X < 0.3 || Y < 0.3 || X > 29.7 || Y > 29.7) continue;
    // シミュレーション格子 (0.1mm) の誤差ぶん外側で評価
    const dd = d + 0.12;
    const surf = dd < 12 ? 3 + Math.sqrt(144 - dd * dd) : 3;
    const h = sim.hm[y * sim.nx + x];
    if (h < surf - 0.05) gouge++;
    if (d < 11 && h > surf + 0.6) high++;
  }
  console.log({ gouge, high });
  assert.equal(gouge, 0);
  assert.ok(high < 200, '仕上げ残りが多すぎる ' + high);
});

test('tilted STL is laid flat automatically', async () => {
  const { autoOrient, trisBounds, analyzeTris } = await import('../src/import/stl.js');
  const base = new THREE.ExtrudeGeometry(rectShape(40, 30, [circlePath(8, 8, 2.5)]), { depth: 3, bevelEnabled: false, curveSegments: 48 });
  const ring = new THREE.ExtrudeGeometry(rectShape(40, 30, [circlePath(8, 8, 2.5), rectPath(15, 10, 20, 10)]), { depth: 3, bevelEnabled: false, curveSegments: 48 });
  ring.translate(0, 0, 3);
  // 斜めに傾けて、さらに Z まわりにも回す
  for (const g of [base, ring]) { g.rotateX(0.7); g.rotateY(-0.4); g.rotateZ(0.5); }
  const tilted = trisOf([base, ring]);
  assert.equal(analyzeTris(tilted).isPlate, false, '傾いた状態では板と判定されない');
  const { tris, flipped } = autoOrient(tilted);
  assert.ok(flipped);
  const b = trisBounds(tris);
  console.log('bounds', (b.x1 - b.x0).toFixed(3), (b.y1 - b.y0).toFixed(3), (b.z1 - b.z0).toFixed(3));
  assert.ok(Math.abs(b.z1 - b.z0 - 6) < 0.001, '高さ 6mm');
  const dims = [b.x1 - b.x0, b.y1 - b.y0].sort((a, c) => a - c);
  assert.ok(Math.abs(dims[0] - 30) < 0.02 && Math.abs(dims[1] - 40) < 0.02, '40×30 に戻る');
  const job = defaultJob();
  const part = partFromSTL('tilted', tris, job);
  assert.equal(part.kind, 'plate');
  // 一番広い面 (ポケットの無い底面) が下 → ポケットは上向き
  assert.deepEqual(part.features.map(f => f.type).sort(), ['inside', 'outside', 'pocket']);
});

test('upright-on-side plate is laid on its big face', async () => {
  const { autoOrient, trisBounds } = await import('../src/import/stl.js');
  const g = new THREE.BoxGeometry(50, 4, 20); // 板が立っている
  const { tris, flipped } = autoOrient(trisOf([g]));
  const b = trisBounds(tris);
  assert.ok(flipped);
  assert.ok(Math.abs(b.z1 - b.z0 - 4) < 0.01, '厚み 4mm が Z になる');
});

test('already-flat model is left as is', async () => {
  const { autoOrient } = await import('../src/import/stl.js');
  const g = new THREE.BoxGeometry(50, 20, 4); g.translate(25, 10, 2);
  const t = trisOf([g]);
  const r = autoOrient(t);
  assert.equal(r.flipped, false);
  assert.equal(r.rotatedZ, 0);
});

test('lay-flat is precise for arbitrarily rotated plate (no residual tilt)', async () => {
  const { autoOrient, trisBounds } = await import('../src/import/stl.js');
  const s = rectShape(30, 140, [circlePath(10, 10, 1.6), circlePath(20, 120, 1.6)]);
  const g = new THREE.ExtrudeGeometry(s, { depth: 1.5, bevelEnabled: false, curveSegments: 32 });
  g.rotateX(1.234); g.rotateY(-0.777); g.rotateZ(2.1);
  const { tris } = autoOrient(trisOf([g]));
  const b = trisBounds(tris);
  assert.ok(Math.abs(b.z1 - b.z0 - 1.5) < 0.001, `厚み ${(b.z1 - b.z0).toFixed(4)}`);
  const job = defaultJob();
  const part = partFromSTL('arm', tris, job);
  assert.equal(part.features.filter(f => f.type === 'inside').length, 2, '穴が2つとも認識される');
});

test('φ3.2 hole with φ3 end mill is cut through', () => {
  const g = new THREE.ExtrudeGeometry(rectShape(30, 20, [circlePath(10, 10, 1.6)]), { depth: 1.5, bevelEnabled: false, curveSegments: 48 });
  const job = defaultJob();
  const part = partFromSTL('m3', trisOf([g]), job);
  job.stock = { w: 42, h: 32, t: 1.5 };
  part.instances[0] = { x: 6, y: 6, rot: 0 };
  const r = plan({ job, parts: [part] });
  assert.deepEqual(r.warnings, []);
  const sim = new StockSim(42, 32, 1.5, 0.05, 3);
  for (const tj of r.toolJobs) simulateAll(sim, tj.moves, tj.tool.diameter);
  for (const [dx, dy] of [[0, 0], [1.4, 0], [-1.4, 0], [0, 1.4], [0, -1.4]]) assert.ok(sim.heightAt(16 + dx, 16 + dy) <= 0, `穴の中 (${dx},${dy}) が抜けている`);
  assert.ok(sim.heightAt(16 + 1.8, 16) > 1.4, '穴の外は残る');
});
