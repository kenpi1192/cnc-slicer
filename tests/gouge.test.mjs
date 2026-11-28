// シミュレーションで「部品を削り過ぎていないか / 穴が抜けているか」を確認
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDXF } from '../src/import/dxf.js';
import { partFrom2D, instanceXf } from '../src/core/features.js';
import { defaultJob } from '../src/core/settings.js';
import { plan } from '../src/core/planner.js';
import { StockSim, simulateAll } from '../src/core/simulate.js';
import { pointInRegion, transformLoops, offset, normalize, segDist } from '../src/core/geom.js';

function distToLoops(x, y, loops) {
  let d = Infinity;
  for (const l of loops) for (let i = 0; i < l.length; i++) d = Math.min(d, segDist([x, y], l[i], l[(i + 1) % l.length]));
  return d;
}

for (const dir of ['climb', 'conventional']) test(`bracket is cut correctly (${dir})`, () => {
  const job = defaultJob();
  job.strategy.direction = dir;
  const part = partFrom2D('b', parseDXF(readFileSync(new URL('../samples/bracket.dxf', import.meta.url), 'utf8')), job);
  part.instances[0] = { x: 6, y: 6, rot: 0 };
  job.stock = { w: 92, h: 62, t: 3 };
  const r = plan({ name: 't', job, parts: [part] });
  const sim = new StockSim(92, 62, 3, 0.1, 3);
  for (const tj of r.toolJobs) simulateAll(sim, tj.moves, tj.tool.diameter);
  const xf = instanceXf(part, part.instances[0]);
  const feats = part.features.map(f => ({ f, loops: transformLoops([f.geom.loop || f.geom.path], xf) }));
  const outer = feats.find(x => x.f.type === 'outside').loops;
  const holes = feats.filter(x => ['inside', 'drill'].includes(x.f.type));
  const pocket = feats.find(x => x.f.type === 'pocket');
  const spot = feats.find(x => x.f.type === 'spot');
  let gouge = 0, notCut = 0, tabCells = 0, pocketBad = 0;
  for (let y = 0; y < sim.ny; y++) for (let x = 0; x < sim.nx; x++) {
    const X = sim.x0 + x * sim.res, Y = sim.y0 + y * sim.res;
    const h = sim.hm[y * sim.nx + x];
    const inPart = pointInRegion(X, Y, outer);
    const inHole = holes.some(hh => pointInRegion(X, Y, hh.loops));
    const inPocket = pointInRegion(X, Y, pocket.loops);
    const nearEdge = Math.min(distToLoops(X, Y, outer), ...holes.map(hh => distToLoops(X, Y, hh.loops)), distToLoops(X, Y, pocket.loops)) < 0.15;
    const nearSpot = Math.hypot(X - spot.loops[0][0][0] + 0.8, Y - spot.loops[0][0][1]) < 2;
    if (nearEdge || nearSpot) continue;
    if (inPart && !inHole && !inPocket && h < 3 - 1e-3) gouge++;
    if (inPocket && Math.abs(h - 1.5) > 0.02 && distToLoops(X, Y, pocket.loops) > 1.6) pocketBad++;
    const hh = holes.find(q => pointInRegion(X, Y, q.loops));
    if (hh && (hh.f.type === 'drill' || distToLoops(X, Y, hh.loops) < 2.8) && h > 0.01) notCut++;
    // 外周の溝 (外形から 0.3〜2.5mm 外側)
    if (!inPart && distToLoops(X, Y, outer) > 0.3 && distToLoops(X, Y, outer) < 2.6 && h > 0.01) tabCells++;
  }
  console.log({ dir, gouge, notCut, pocketBad, tabCells, warnings: r.warnings });
  assert.equal(gouge, 0, '部品を削り込んでいる');
  assert.equal(notCut, 0, '穴が抜けていない');
  assert.equal(pocketBad, 0, 'ポケット底の深さが違う');
  assert.ok(tabCells > 50, 'タブが残っていない');
});
