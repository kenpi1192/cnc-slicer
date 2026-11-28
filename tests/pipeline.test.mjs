import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDXF } from '../src/import/dxf.js';
import { partFrom2D } from '../src/core/features.js';
import { defaultJob } from '../src/core/settings.js';
import { plan } from '../src/core/planner.js';
import { buildTapFiles } from '../src/core/gcode.js';
import { depthLevels } from '../src/core/toolpath.js';

function project() {
  const job = defaultJob();
  const data = parseDXF(readFileSync(new URL('../samples/bracket.dxf', import.meta.url), 'utf8'));
  const part = partFrom2D('bracket', data, job);
  part.instances[0] = { x: 6, y: 6, rot: 0 };
  job.stock = { w: 92, h: 62, t: 3, auto: false, margin: 6 };
  return { name: 'test', job, parts: [part] };
}

test('DXF features are recognised', () => {
  const p = project();
  const types = p.parts[0].features.map(f => f.type).sort();
  assert.deepEqual(types, ['drill', 'drill', 'drill', 'drill', 'inside', 'inside', 'outside', 'pocket', 'spot'].sort());
});

test('plan + tap', () => {
  const p = project();
  const r = plan(p);
  console.log(r.warnings);
  assert.ok(r.toolJobs.length >= 1);
  for (const tj of r.toolJobs) {
    console.log(tj.tool.name, tj.moves.length, 'moves', tj.stats.time.toFixed(1), 'min', 'zmin', tj.stats.zmin.toFixed(3));
    // 捨て板への切り込みは overcut 以内
    assert.ok(tj.stats.zmin >= -0.2 - 1e-6);
  }
  const files = buildTapFiles(p, r, 'bracket');
  for (const f of files) console.log(f.name, f.lines, 'lines');
  const t = files[0].text;
  assert.match(t, /G21/);
  assert.match(t, /M3 S\d+/);
  assert.match(t, /M30/);
  assert.ok(!/NaN|undefined|Infinity/.test(files.map(f => f.text).join('')));
});

test('アルミは上面の 1 パス目だけ浅く切り込む', () => {
  const r3 = (a) => a.map(z => Math.round(z * 1000) / 1000);
  // 上面 3mm から -0.2mm まで、通常 0.4mm、上面だけ 0.1mm
  assert.deepEqual(r3(depthLevels(3, -0.2, 0.4, { top: 3, doc: 0.1 })), [2.9, ...r3(depthLevels(2.9, -0.2, 0.4))]);
  assert.deepEqual(r3(depthLevels(2, 1, 0.4, { top: 3, doc: 0.1 })), r3(depthLevels(2, 1, 0.4)), '上面より下から始まる段は対象外');
  const skins = (p) => plan(p).toolJobs.map(tj => tj.cut.skinDoc);
  const p = project();
  assert.equal(p.job.material, 'alu');
  assert.ok(skins(p).every(d => d === 0.1));
  // 外周カットに Z2.9 の一周がある
  const tj = plan(p).toolJobs[0];
  assert.ok(tj.moves.filter(m => m.g === 1 && Math.abs(m.z - 2.9) < 1e-6).length > 10);
  const q = project(); q.job.strategy.topSkin = 0;
  assert.ok(skins(q).every(d => d === 0));
  const a = project(); a.job.material = 'acrylic';
  assert.ok(skins(a).every(d => d === 0));
});
