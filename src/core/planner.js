// スライス (ツールパス計画) 本体: 部品・フィーチャー・設定 → 工具ごとの動作リスト
import { getTool, getCut, getHeights, tabHeight } from './settings.js';
import { FEATURE_TYPES, instanceXf, instanceSize } from './features.js';
import { normalize, offset, regionArea, transformLoops, pieces, bbox, circleLoop } from './geom.js';
import { PathBuilder, profile, pocket, drill, engrave, facing, rough3d, finish3d, make3DMaps } from './toolpath.js';

const ORDER = { facing: 0, spot: 1, drill: 2, engrave: 3, pocket: 4, rough3d: 5, finish3d: 6, inside: 7, outside: 8 };

export function plan(project, onProgress = () => {}) {
  const job = project.job;
  const T = job.stock.t;
  const warnings = [];
  const warn = (m) => { if (!warnings.includes(m)) warnings.push(m); };
  const face = job.facing.enabled ? Math.max(0, job.facing.depth) : 0;
  const top = T - face;
  const overcut = Math.max(0, job.strategy.overcut);
  const H = getHeights(job);
  const tabZ = tabHeight(job);
  const main = getTool(job, job.toolId);
  const toolsDesc = job.tools.slice().sort((a, b) => b.diameter - a.diameter);

  // ---- 操作の収集 ----
  const ops = [];
  for (const part of project.parts) {
    for (let ii = 0; ii < part.instances.length; ii++) {
      const inst = part.instances[ii];
      const xf = instanceXf(part, inst);
      const sz = instanceSize(part, inst);
      if (inst.x < -1e-6 || inst.y < -1e-6 || inst.x + sz.w > job.stock.w + 1e-6 || inst.y + sz.h > job.stock.h + 1e-6) {
        warn(`「${part.name}」が素材からはみ出しています`);
      }
      if (part.kind !== '2d') {
        if (part.height > T + 0.01) warn(`「${part.name}」の高さ ${part.height.toFixed(2)}mm が板厚 ${T}mm より大きいです (上側が削れません)`);
      }
      // STL の上面が素材上面より低い場合は、外形の内側を面出し
      if (part.kind === 'plate' && part.height < top - 0.01) {
        const fill = outerFill(part, xf);
        ops.push({ type: 'pocket', label: `${part.name}: 上面の高さ合わせ`, region: offset(fill, main.diameter * 0.6), zFrom: top, zTo: part.height, part, toolId: job.toolId, auto: false });
      }
      for (const f of part.features) {
        if (f.type === 'none') continue;
        const op = { type: f.type, feature: f, part, inst, xf, label: `${part.name}${part.instances.length > 1 ? ` #${ii + 1}` : ''}: ${f.label || FEATURE_TYPES[f.type].name}`, toolId: f.toolId, auto: f.toolId === 'auto' };
        const thru = f.depth == null || f.depth >= T - 1e-6;
        // 深さ
        if (part.kind === '2d') {
          op.zFrom = top;
          if (f.type === 'spot') op.zTo = top - job.strategy.spotDepth;
          else if (f.type === 'engrave') op.zTo = top - (f.depth || 0.3);
          else if (f.type === 'pocket') op.zTo = Math.max(-overcut, top - (f.depth ?? 1));
          else op.zTo = thru ? -overcut : Math.max(-overcut, top - f.depth);
        } else {
          op.zFrom = f.zFrom != null && f.zFrom < part.height - 1e-4 ? f.zFrom : top;
          if (f.type === 'pocket') op.zTo = f.zTo;
          else if (f.type === 'spot') op.zTo = top - job.strategy.spotDepth;
          else if (f.type === 'engrave') op.zTo = top - (f.depth || 0.3);
          else op.zTo = f.depth == null ? -overcut : Math.max(-overcut, top - f.depth);
          op.zTo = Math.min(op.zTo, op.zFrom);
        }
        op.thru = op.zTo < 0;
        // 形状 (素材座標)
        const g = f.geom;
        if (g.kind === 'circle') { const c = xf(g.cx, g.cy); op.circle = { cx: c[0], cy: c[1], r: g.r }; op.loop = transformLoops([g.loop], xf)[0]; }
        else if (g.kind === 'loop') op.loop = transformLoops([g.loop], xf)[0];
        else if (g.kind === 'region') op.region = transformLoops(g.region, xf);
        else if (g.kind === 'open') op.path = transformLoops([g.path], xf)[0];
        if (f.type === 'pocket' && op.loop) op.region = normalize([op.loop, ...transformLoops(f.children || [], xf)]);
        if (f.type === 'pocket' && op.circle && !op.region) op.region = normalize([op.loop]);
        ops.push(op);
      }
    }
  }
  if (face > 0) ops.unshift({ type: 'facing', label: '上面の面出し', toolId: job.toolId, auto: false, zFrom: T, zTo: top });

  // ---- 工具の自動選択 ----
  for (const op of ops) {
    let tool = op.auto ? main : getTool(job, op.toolId);
    if (op.auto && job.autoTool) {
      if (op.type === 'inside' || op.type === 'pocket') {
        const reg = op.region || normalize([op.loop]);
        const A = Math.abs(regionArea(reg));
        const cands = toolsDesc.filter(t => t.diameter <= main.diameter + 1e-9);
        let pick = null;
        for (const t of cands) {
          const inner = offset(reg, -t.diameter / 2);
          if (!inner.length) continue;
          const back = Math.abs(regionArea(offset(inner, t.diameter / 2)));
          if (back >= A * 0.97) { pick = t; break; }
          if (!pick) pick = t;
        }
        if (pick) {
          // 大きい工具でほぼ削れるなら大きい方を優先 (工具交換を減らす)
          tool = pick;
        }
      }
    }
    op.tool = tool;
    if (op.type === 'drill' && op.circle && Math.abs(op.circle.r * 2 - tool.diameter) > 0.15) {
      if (op.circle.r * 2 > tool.diameter) { op.type = 'inside'; }
      else warn(`${op.label}: 穴 φ${(op.circle.r * 2).toFixed(2)} に対して工具 φ${tool.diameter} が太いです`);
    }
    const depth = op.zFrom - op.zTo;
    if (depth > tool.fluteLength + 0.01 && op.type !== 'drill') warn(`${op.label}: 深さ ${depth.toFixed(1)}mm が刃長 ${tool.fluteLength}mm を超えています`);
  }

  // ---- 工具ごとにまとめる。外周カットを含む工具は最後 ----
  const groups = new Map();
  for (const op of ops) {
    if (!groups.has(op.tool.id)) groups.set(op.tool.id, { tool: op.tool, ops: [] });
    groups.get(op.tool.id).ops.push(op);
  }
  const gl = [...groups.values()].sort((a, b) => {
    const ao = a.ops.some(o => o.type === 'outside') ? 1 : 0, bo = b.ops.some(o => o.type === 'outside') ? 1 : 0;
    const af = a.ops.some(o => o.type === 'facing') ? -1 : 0, bf = b.ops.some(o => o.type === 'facing') ? -1 : 0;
    return (af - bf) || (ao - bo) || (b.tool.diameter - a.tool.diameter);
  });

  const toolJobs = [];
  let gi = 0;
  for (const g of gl) {
    gi++;
    const cut = getCut(job, g.tool);
    const ctx = {
      tool: g.tool, cut, top, stockTop: T, retractZ: T + H.retract, safeZ: T + H.safe,
      direction: job.strategy.direction, entry: job.strategy.entry, finishPass: job.strategy.finishPass,
      warn,
    };
    const pb = new PathBuilder(ctx);
    pb.start();
    const sorted = sortOps(g.ops);
    const opInfo = [];
    for (let oi = 0; oi < sorted.length; oi++) {
      const op = sorted[oi];
      pb.setOp(oi);
      opInfo.push({ label: op.label, type: op.type });
      onProgress(`${g.tool.name}: ${op.label}`);
      const tabs = { enabled: job.tabs.enabled && op.thru && op.type === 'outside', count: job.tabs.count, width: job.tabs.width, z: tabZ };
      switch (op.type) {
        case 'facing': facing(pb, ctx, job.stock.w, job.stock.h, op.zFrom, op.zTo); break;
        case 'outside':
          if (op.loop) profile(pb, ctx, op.loop, 'outside', op.zFrom, op.zTo, { tabs, label: op.label });
          break;
        case 'inside':
          if (!op.loop) break;
          if (op.thru && job.strategy.clearSmallHoles && isSmallHole(op.loop, g.tool)) {
            pocket(pb, ctx, normalize([op.loop]), op.zFrom, op.zTo, { label: op.label });
          } else profile(pb, ctx, op.loop, 'inside', op.zFrom, op.zTo, { label: op.label });
          break;
        case 'pocket':
          pocket(pb, ctx, op.region || normalize([op.loop]), op.zFrom, op.zTo, { label: op.label });
          break;
        case 'drill': {
          const c = op.circle || centerOf(op.loop);
          drill(pb, ctx, c.cx, c.cy, op.zFrom, op.zTo, job.strategy.peck);
          break;
        }
        case 'spot': {
          const c = op.circle || centerOf(op.loop);
          drill(pb, ctx, c.cx, c.cy, op.zFrom, op.zTo, 0);
          break;
        }
        case 'engrave':
          if (op.path) engrave(pb, ctx, op.path, false, op.zFrom, op.zTo);
          else if (op.loop) engrave(pb, ctx, op.loop, true, op.zFrom, op.zTo);
          break;
        case 'rough3d':
        case 'finish3d': {
          const fill = outerFill(op.part, op.xf);
          if (!fill.length) { warn(`${op.label}: 外形が取れませんでした`); break; }
          const res = op.type === 'rough3d' ? Math.max(0.1, Math.min(0.3, g.tool.diameter / 10)) : Math.max(0.06, Math.min(0.2, g.tool.diameter / 16));
          const maps = make3DMaps(op.part, op.inst, op.xf, fill, g.tool, cut.finish, res);
          if (op.type === 'rough3d') rough3d(pb, ctx, maps, fill, top);
          else finish3d(pb, ctx, maps, fill, top, job.finish3d.strategy, job.finish3d.stepoverPct, job.finish3d.stepdown);
          break;
        }
      }
    }
    pb.retract();
    const last = pb.cur;
    if (last && !Number.isNaN(last.x)) pb.rapid(last.x, last.y, ctx.safeZ);
    const stats = moveStats(pb.moves, job.machine.rapid);
    checkBounds(pb.moves, job, g.tool, warn, overcut);
    toolJobs.push({ index: gi, tool: g.tool, cut, moves: pb.moves, ops: opInfo, stats, heights: { retract: ctx.retractZ, safe: ctx.safeZ } });
  }
  if (!ops.length) warn('加工するものがありません。ファイルを読み込んでください。');
  if (job.stock.w > job.machine.x || job.stock.h > job.machine.y) warn(`素材 ${job.stock.w}×${job.stock.h} が加工範囲 ${job.machine.x}×${job.machine.y} を超えています`);
  if (T + H.safe > job.machine.z) warn('板厚 + 安全高さが Z ストロークを超えています');
  const total = toolJobs.reduce((s, j) => s + j.stats.time, 0);
  return { toolJobs, warnings, totalTime: total, top, T };
}

// 抜きカスの幅が工具径の 2 倍未満になる穴 (= 穴の内接幅がおよそ工具径の 4 倍以下)
function isSmallHole(loop, tool) {
  const reg = normalize([loop]);
  return offset(reg, -tool.diameter * 2).length === 0;
}

function centerOf(loop) {
  const b = bbox([loop]);
  return { cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2 };
}

// 部品の外形を穴なしで塗りつぶした領域 (素材座標)
export function outerFill(part, xf) {
  const outs = part.features.filter(f => f.geom && (f.geom.kind === 'loop' || f.geom.kind === 'circle') && (f.type === 'outside' || (f.label || '').startsWith('外形')));
  let loops = outs.map(f => f.geom.loop);
  if (!loops.length && part.loops && part.loops.length) loops = pieces(part.loops).map(p => p.outer);
  if (!loops.length) loops = [[[0, 0], [part.w, 0], [part.w, part.h], [0, part.h]]];
  return normalize(transformLoops(loops, xf), 1);
}

function sortOps(ops) {
  const byType = {};
  for (const o of ops) (byType[o.type] = byType[o.type] || []).push(o);
  const out = [];
  let cur = [0, 0];
  for (const t of Object.keys(ORDER).sort((a, b) => ORDER[a] - ORDER[b])) {
    let list = byType[t] || [];
    if (t === 'pocket') {
      // 浅いものから (段差は上から順に)
      const levels = [...new Set(list.map(o => o.zFrom))].sort((a, b) => b - a);
      for (const zf of levels) {
        const grp = list.filter(o => o.zFrom === zf);
        nnAppend(grp, out, cur);
        cur = lastPt(out[out.length - 1]) || cur;
      }
      continue;
    }
    nnAppend(list, out, cur);
    if (out.length) cur = lastPt(out[out.length - 1]) || cur;
  }
  return out;
}
function opPt(o) {
  if (o.circle) return [o.circle.cx, o.circle.cy];
  if (o.loop) return o.loop[0];
  if (o.path) return o.path[0];
  if (o.region && o.region[0]) return o.region[0][0];
  return null;
}
function lastPt(o) { return opPt(o); }
function nnAppend(list, out, start) {
  const rest = list.slice();
  let cur = start;
  while (rest.length) {
    let bi = 0, bd = Infinity;
    rest.forEach((o, i) => { const p = opPt(o); const d = p ? (p[0] - cur[0]) ** 2 + (p[1] - cur[1]) ** 2 : 0; if (d < bd) { bd = d; bi = i; } });
    const o = rest.splice(bi, 1)[0];
    out.push(o);
    cur = opPt(o) || cur;
  }
}

export function moveStats(moves, rapidRate) {
  let time = 0, feedLen = 0, rapidLen = 0, prev = null;
  let zmin = Infinity;
  for (const m of moves) {
    if (prev && !Number.isNaN(prev.x) && !Number.isNaN(m.x)) {
      const d = Math.hypot(m.x - prev.x, m.y - prev.y, m.z - prev.z);
      if (m.g === 0) { rapidLen += d; time += d / rapidRate; }
      else { feedLen += d; time += d / Math.max(1, m.f); }
    } else if (prev) {
      const d = Math.abs(m.z - prev.z);
      rapidLen += d; time += d / rapidRate;
    }
    if (m.z < zmin) zmin = m.z;
    prev = m;
    m.t = time; // 累積時間 (分)
  }
  return { time: time * 1.12, feedLen, rapidLen, zmin, moves: moves.length };
}

function checkBounds(moves, job, tool, warn, overcut) {
  const r = tool.diameter / 2;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const m of moves) {
    if (Number.isNaN(m.x)) continue;
    if (m.g === 1 && m.z < -overcut - 1e-3) warn(`捨て板に ${(-m.z).toFixed(2)}mm 以上切り込む動作があります`);
    if (m.g === 0 && m.z < -1e-3) warn('早送りで素材の下まで下がる動作があります (要確認)');
    x0 = Math.min(x0, m.x - r); x1 = Math.max(x1, m.x + r); y0 = Math.min(y0, m.y - r); y1 = Math.max(y1, m.y + r);
  }
  if (x1 - x0 > job.machine.x || y1 - y0 > job.machine.y) warn('工具の移動範囲が機械の加工範囲を超えています');
}

export { circleLoop };
