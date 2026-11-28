// 読み込んだ形状から「加工フィーチャー」を自動認識する
import { signedArea, pointInRegion, detectCircle, bbox, normalize, pieces, difference, offset, regionArea, transformLoops } from './geom.js';
import { analyzeTris, sliceAt, trisBounds } from '../import/stl.js';

let _id = 1;
export const uid = (p = 'f') => `${p}${Date.now().toString(36)}${(_id++).toString(36)}`;

export const FEATURE_TYPES = {
  outside: { name: '外周カット', color: '#4fc3f7' },
  inside: { name: '内周カット (穴)', color: '#ffb74d' },
  pocket: { name: 'ポケット', color: '#ba68c8' },
  drill: { name: '穴あけ (突き)', color: '#e57373' },
  spot: { name: '位置マーク', color: '#f06292' },
  engrave: { name: '線上 (彫刻)', color: '#aed581' },
  rough3d: { name: '3D 荒取り', color: '#7986cb' },
  finish3d: { name: '3D 仕上げ', color: '#4db6ac' },
  none: { name: '加工しない', color: '#757575' },
};

export function allowedTypes(f) {
  if (f.geom.kind === 'circle') return ['inside', 'drill', 'spot', 'outside', 'pocket', 'engrave', 'none'];
  if (f.geom.kind === 'loop') return ['outside', 'inside', 'pocket', 'engrave', 'none'];
  if (f.geom.kind === 'open') return ['engrave', 'none'];
  if (f.geom.kind === 'region') return ['pocket', 'none'];
  if (f.geom.kind === 'mesh') return [f.type, 'none'];
  return ['none'];
}

function layerHint(layer) {
  const s = (layer || '').toLowerCase();
  const num = (/(\d+(?:\.\d+)?)/.exec(s) || [])[1];
  if (/pocket|ポケット|ざぐり|座ぐり/.test(s)) return { type: 'pocket', depth: num ? +num : 1 };
  if (/engrave|彫刻|刻印|mark|けがき/.test(s)) return { type: 'engrave', depth: num ? +num : 0.3 };
  if (/drill|ドリル/.test(s)) return { type: 'drill' };
  if (/ignore|無視|construct|補助|dim|寸法|text|文字/.test(s)) return { type: 'none' };
  return null;
}

// 2D (DXF/SVG) の取り込み → Part
export function partFrom2D(name, data, job) {
  const loops0 = data.closed.map(c => c.pts);
  const opens0 = data.open.map(c => c.pts);
  const all = loops0.concat(opens0);
  if (!all.length) throw new Error('閉じた形状が見つかりませんでした');
  const b = bbox(all);
  const sh = (l) => l.map(p => [p[0] - b.x0, p[1] - b.y0]);
  const loops = loops0.map(sh), opens = opens0.map(sh);
  const part = { id: uid('p'), name, kind: '2d', loops, opens, w: b.w, h: b.h, features: [], instances: [{ x: 0, y: 0, rot: 0 }] };

  // 入れ子の深さ
  const areas = loops.map(l => Math.abs(signedArea(l)));
  const depth = loops.map((l, i) => {
    let d = 0;
    const p = l[0];
    for (let j = 0; j < loops.length; j++) {
      if (j !== i && areas[j] > areas[i] && pointInRegion(p[0], p[1], [loops[j]])) d++;
    }
    return d;
  });
  const parent = loops.map((l, i) => {
    let best = -1, ba = Infinity;
    for (let j = 0; j < loops.length; j++) {
      if (j !== i && depth[j] === depth[i] - 1 && areas[j] < ba && pointInRegion(l[0][0], l[0][1], [loops[j]])) { ba = areas[j]; best = j; }
    }
    return best;
  });
  const order = loops.map((_, i) => i).sort((a, b) => depth[a] - depth[b] || areas[b] - areas[a]);
  let nOut = 0, nIn = 0;
  for (const i of order) {
    const loop = loops[i];
    const circle = detectCircle(loop);
    const hint = layerHint(data.closed[i].layer);
    const children = loops.map((_, j) => j).filter(j => parent[j] === i);
    const f = {
      id: uid(), type: 'none', depth: null, toolId: 'auto', layer: data.closed[i].layer,
      geom: circle ? { kind: 'circle', ...circle, loop } : { kind: 'loop', loop },
      children: children.map(j => loops[j]),
    };
    if (depth[i] % 2 === 0) { f.type = 'outside'; f.label = `外形 ${++nOut}`; }
    else {
      f.label = circle ? `穴 φ${(circle.r * 2).toFixed(2)}` : `内側 ${++nIn}`;
      f.type = 'inside';
      if (circle) classifyCircle(f, job);
    }
    if (hint) { f.type = hint.type; if (hint.depth) f.depth = hint.depth; if (hint.type === 'drill' && !circle) f.type = 'inside'; }
    if (f.type === 'pocket' && f.depth == null) f.depth = 1;
    part.features.push(f);
  }
  opens.forEach((pts, k) => {
    const hint = layerHint(data.open[k].layer);
    part.features.push({
      id: uid(), type: hint && hint.type === 'engrave' ? 'engrave' : 'none', depth: hint && hint.depth ? hint.depth : 0.3,
      toolId: 'auto', geom: { kind: 'open', path: pts }, label: `開いた線 ${k + 1}`, layer: data.open[k].layer,
    });
  });
  return part;
}

export function classifyCircle(f, job) {
  const d = f.geom.r * 2;
  const tools = job.tools.slice().sort((a, b) => b.diameter - a.diameter);
  const match = tools.find(t => Math.abs(t.diameter - d) <= 0.1);
  const smallest = tools[tools.length - 1];
  if (match) { f.type = 'drill'; f.toolId = match.id; }
  else if (d < smallest.diameter - 0.1) { f.type = job.strategy.smallHole === 'none' ? 'none' : 'spot'; f.toolId = 'auto'; }
  else { f.type = 'inside'; f.toolId = 'auto'; }
}

// STL → Part (板もの or 3D)
export function partFromSTL(name, tris, job) {
  const bnd = trisBounds(tris);
  const info = analyzeTris(tris);
  const height = bnd.z1 - bnd.z0;
  const part = { id: uid('p'), name, kind: info.isPlate ? 'plate' : '3d', tris, height, w: bnd.x1 - bnd.x0, h: bnd.y1 - bnd.y0, features: [], loops: [], opens: [], instances: [{ x: 0, y: 0, rot: 0 }] };
  rebuildSTLFeatures(part, job, info);
  return part;
}

export function rebuildSTLFeatures(part, job, info) {
  const tris = part.tris;
  const bnd = trisBounds(tris);
  part.height = bnd.z1 - bnd.z0;
  part.w = bnd.x1 - bnd.x0; part.h = bnd.y1 - bnd.y0;
  info = info || analyzeTris(tris);
  part.kind = info.isPlate ? 'plate' : '3d';
  const top = bnd.z1;
  const levels = info.levels.filter(z => z > 1e-3 && z < top - 1e-3); // 中間の水平面
  const allLv = [0].concat(levels, [top]);
  const sec = (z) => clean0(normalize(sliceAt(tris, z)));
  // 底近くの断面 = 貫通形状
  const zLow = Math.min(0.05, allLv[1] * 0.5);
  let S0 = sec(Math.max(1e-3, zLow));
  if (!S0.length) S0 = sec(top * 0.5);
  part.loops = S0;
  part.features = [];
  part.levels = allLv;
  let nOut = 0, nIn = 0;
  for (const pc of pieces(S0)) {
    part.features.push({ id: uid(), type: 'outside', depth: null, toolId: 'auto', geom: { kind: 'loop', loop: pc.outer }, children: [], label: `外形 ${++nOut}` });
    for (const h of pc.holes) {
      const circle = detectCircle(h);
      const f = { id: uid(), type: 'inside', depth: null, toolId: 'auto', geom: circle ? { kind: 'circle', ...circle, loop: h } : { kind: 'loop', loop: h }, children: [], label: circle ? `穴 φ${(circle.r * 2).toFixed(2)}` : `内側 ${++nIn}` };
      if (circle) classifyCircle(f, job);
      part.features.push(f);
    }
  }
  if (part.kind === 'plate') {
    // 段差 (ポケット) を上から順に
    for (let i = allLv.length - 2; i >= 1; i--) {
      const zTo = allLv[i], zFrom = allLv[i + 1];
      const Si = sec((allLv[i] + allLv[i + 1]) / 2);
      let reg = difference(S0, Si);
      reg = clean0(offset(offset(reg, -0.01), 0.01));
      for (const pc of pieces(reg)) {
        const r = [pc.outer, ...pc.holes];
        if (Math.abs(regionArea(r)) < 0.05) continue;
        part.features.push({ id: uid(), type: 'pocket', zFrom, zTo, toolId: 'auto', geom: { kind: 'region', region: r }, label: `段差 Z${zTo.toFixed(2)} (深さ ${(top - zTo).toFixed(2)})` });
      }
    }
  } else {
    part.features.unshift(
      { id: uid(), type: 'rough3d', toolId: 'auto', geom: { kind: 'mesh' }, label: '3D 荒取り' },
      { id: uid(), type: 'finish3d', toolId: 'auto', geom: { kind: 'mesh' }, label: '3D 仕上げ' },
    );
  }
}

function clean0(loops) { return loops.filter(l => l.length >= 3 && Math.abs(signedArea(l)) > 1e-4); }

// 配置 (回転 0/90/180/270) を適用する変換。部品の左下が (x,y) になる
export function instanceXf(part, inst) {
  const r = ((inst.rot || 0) % 360 + 360) % 360;
  const w = part.w, h = part.h;
  return (x, y) => {
    let X, Y;
    if (r === 90) { X = h - y; Y = x; }
    else if (r === 180) { X = w - x; Y = h - y; }
    else if (r === 270) { X = y; Y = w - x; }
    else { X = x; Y = y; }
    return [X + inst.x, Y + inst.y];
  };
}
export function instanceSize(part, inst) {
  const r = ((inst.rot || 0) % 360 + 360) % 360;
  return (r === 90 || r === 270) ? { w: part.h, h: part.w } : { w: part.w, h: part.h };
}
export function xfLoops(loops, xf) { return transformLoops(loops, xf); }
