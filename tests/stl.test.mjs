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
