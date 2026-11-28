import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync, crc32 } from 'node:zlib';
import { parse3MF } from '../src/import/threemf.js';
import { trisBounds, autoOrient } from '../src/import/stl.js';
import { partFromSTL } from '../src/core/features.js';
import { defaultJob } from '../src/core/settings.js';

// 最小 ZIP ライター (deflate)
function zip(files) {
  const locals = [], centrals = [];
  let off = 0;
  for (const [name, str] of Object.entries(files)) {
    const raw = Buffer.from(str), data = deflateRawSync(raw), nb = Buffer.from(name), crc = crc32(raw) >>> 0;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nb.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nb, data); centrals.push(ch, nb);
    off += 30 + nb.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  const b = Buffer.concat([...locals, cd, end]);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
}
// 直方体メッシュ (x0..x1, y0..y1, z0..z1)
function boxMesh(x0, y0, z0, x1, y1, z1) {
  const v = [[x0,y0,z0],[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],[x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]];
  const t = [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]];
  return `<mesh><vertices>${v.map(p => `<vertex x="${p[0]}" y="${p[1]}" z="${p[2]}"/>`).join('')}</vertices><triangles>${t.map(a => `<triangle v1="${a[0]}" v2="${a[1]}" v3="${a[2]}"/>`).join('')}</triangles></mesh>`;
}
const rels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;

test('simple 3MF (mm, two build items, transform)', async () => {
  const model = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources><object id="1" name="plate" type="model">${boxMesh(0, 0, 0, 50, 20, 3)}</object><object id="2" name="block" type="model">${boxMesh(0, 0, 0, 10, 10, 10)}</object></resources>
  <build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 100 100 0"/><item objectid="2"/></build></model>`;
  const parts = await parse3MF(zip({ '_rels/.rels': rels, '3D/3dmodel.model': model }));
  assert.equal(parts.length, 2);
  assert.equal(parts[0].name, 'plate');
  const b = trisBounds(parts[0].tris);
  assert.deepEqual([b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0], [100, 100, 50, 20, 3]);
});

test('3MF in inches with component transform', async () => {
  const model = `<model unit="inch"><resources>
  <object id="5" type="model">${boxMesh(0, 0, 0, 2, 1, 0.25)}</object>
  <object id="6" type="model"><components><component objectid="5" transform="0 1 0 -1 0 0 0 0 1 0 0 0"/></components></object>
  </resources><build><item objectid="6" transform="1 0 0 0 1 0 0 0 1 1 1 0"/></build></model>`;
  const [p] = await parse3MF(zip({ '3D/3dmodel.model': model }));
  const b = trisBounds(p.tris);
  // 90° 回転して 2x1 → 1x2 inch、+1inch 平行移動
  assert.ok(Math.abs((b.x1 - b.x0) - 25.4) < 1e-3 && Math.abs((b.y1 - b.y0) - 50.8) < 1e-3, `${b.x1 - b.x0} ${b.y1 - b.y0}`);
  assert.ok(Math.abs(b.z1 - b.z0 - 6.35) < 1e-3);
  assert.ok(Math.abs(b.x0 - 0) < 1e-3 && Math.abs(b.y0 - 25.4) < 1e-3, `origin ${b.x0} ${b.y0}`);
});

test('Orca/Bambu style 3MF (p:path to separate object file) laid flat', async () => {
  const objFile = `<model unit="millimeter"><resources><object id="1" type="model">${boxMesh(0, 0, 0, 40, 3, 25)}</object></resources></model>`;
  const main = `<model unit="millimeter" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"><resources>
  <object id="2" name="立てた板" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></components></object>
  </resources><build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 128 128 0"/></build></model>`;
  const parts = await parse3MF(zip({ '_rels/.rels': rels, '3D/3dmodel.model': main, '3D/Objects/object_1.model': objFile }));
  assert.equal(parts.length, 1);
  assert.equal(parts[0].name, '立てた板');
  const { tris } = autoOrient(parts[0].tris);
  const b = trisBounds(tris);
  assert.ok(Math.abs(b.z1 - b.z0 - 3) < 1e-3, '寝かせると厚み 3mm');
  const part = partFromSTL('x', tris, defaultJob());
  assert.equal(part.kind, 'plate');
});
