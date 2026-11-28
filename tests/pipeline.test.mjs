import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDXF } from '../src/import/dxf.js';
import { partFrom2D } from '../src/core/features.js';
import { defaultJob } from '../src/core/settings.js';
import { plan } from '../src/core/planner.js';
import { buildTapFiles } from '../src/core/gcode.js';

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
