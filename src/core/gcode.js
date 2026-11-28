// Mach3 用 .tap (G コード) 書き出し
import { MATERIALS } from './presets.js';

const fmt = (v) => {
  let s = v.toFixed(3);
  if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
  if (s === '-0') s = '0';
  return s;
};

export function originOffset(job) {
  const { w, h, t } = job.stock;
  const o = job.origin;
  const ox = o.xy === 'center' ? w / 2 : 0;
  const oy = o.xy === 'center' ? h / 2 : o.xy === 'upperleft' ? h : 0;
  const oz = o.z === 'bottom' ? 0 : t;
  return { ox, oy, oz };
}

function ascii(s) {
  // Mach3 のコメントは ASCII のみ・括弧不可
  return String(s).replace(/[()]/g, '').replace(/[^\x20-\x7e]/g, '_').slice(0, 70);
}

function originText(job) {
  const xy = { lowerleft: 'STOCK LOWER-LEFT', center: 'STOCK CENTER', upperleft: 'STOCK UPPER-LEFT' }[job.origin.xy];
  const z = job.origin.z === 'bottom' ? 'SPOILBOARD (STOCK BOTTOM)' : 'STOCK TOP';
  return { xy, z };
}

/**
 * toolJobs をまとめて1つの .tap に (工具交換は M5/M0 で一時停止) するか、
 * 工具ごとに別ファイルにする。
 * 戻り値: [{name, text, lines}]
 */
export function buildTapFiles(project, result, baseName) {
  const job = project.job;
  const out = [];
  const jobs = result.toolJobs;
  if (!jobs.length) return out;
  if (job.output.split === 'file' || jobs.length === 1) {
    jobs.forEach((tj, i) => {
      const lines = [];
      header(lines, project, result, [tj]);
      if (jobs.length > 1) lines.push(`(FILE ${i + 1} OF ${jobs.length})`);
      body(lines, project, tj, true, i === jobs.length - 1);
      footer(lines, project);
      const suffix = jobs.length > 1 ? `_${i + 1}_T${tj.tool.diameter}mm` : '';
      out.push(finish(lines, `${baseName}${suffix}.tap`, job));
    });
  } else {
    const lines = [];
    header(lines, project, result, jobs);
    jobs.forEach((tj, i) => {
      if (i > 0) {
        const { oz } = originOffset(job);
        lines.push('M5');
        lines.push(`G0 Z${fmt(tj.heights.safe - oz)}`);
        lines.push(`(=== TOOL CHANGE: ${ascii(tj.tool.diameter + 'MM ' + tj.tool.flutes + 'F FLAT')} ===)`);
        lines.push('(CHANGE TOOL, RE-ZERO Z, THEN PRESS CYCLE START)');
        lines.push('M0');
      }
      body(lines, project, tj, i === 0, i === jobs.length - 1);
    });
    footer(lines, project);
    out.push(finish(lines, `${baseName}.tap`, job));
  }
  return out;
}

function header(lines, project, result, jobs) {
  const job = project.job;
  const mat = MATERIALS[job.material];
  const o = originText(job);
  const min = jobs.reduce((s, j) => s + j.stats.time, 0);
  if (job.output.comments) {
    lines.push(`(CNC SLICER for MACH3 - ${ascii(job.machine.id || 'CUSTOM')})`);
    lines.push(`(PROJECT: ${ascii(project.name || 'untitled')})`);
    lines.push(`(DATE: ${new Date().toISOString().slice(0, 16).replace('T', ' ')})`);
    lines.push(`(MATERIAL: ${ascii(mat ? mat.en : job.material)}  STOCK ${fmt(job.stock.w)} x ${fmt(job.stock.h)} x ${fmt(job.stock.t)} MM)`);
    lines.push(`(ZERO XY: ${o.xy})`);
    lines.push(`(ZERO Z : ${o.z})`);
    for (const j of jobs) {
      lines.push(`(TOOL: D${fmt(j.tool.diameter)} ${j.tool.flutes}F FLAT  S${Math.round(j.cut.rpm)} F${Math.round(j.cut.feed)} PLUNGE ${Math.round(j.cut.plunge)} DOC ${fmt(j.cut.doc)}${j.cut.skinDoc > 0 ? ` TOP-PASS ${fmt(j.cut.skinDoc)}` : ""})`);
    }
    lines.push(`(EST. TIME: ${Math.ceil(min)} MIN)`);
  }
  lines.push('G90 G94 G17 G21 G40 G49 G80');
  lines.push('G54');
}

function body(lines, project, tj, first, last) {
  const job = project.job;
  const { ox, oy, oz } = originOffset(job);
  const cut = tj.cut;
  lines.push(`G0 Z${fmt(tj.heights.safe - oz)}`);
  lines.push(`M3 S${Math.round(cut.rpm)}`);
  if (job.output.spindleWait > 0) lines.push(`G4 P${fmt(job.output.spindleWait)}`);
  let px = NaN, py = NaN, pz = tj.heights.safe, pf = -1, pg = -1;
  let lastOp = -1;
  const moves = tj.moves;
  const arcs = job.output.arcs;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (m.startZ) continue;
    if (m.op !== lastOp && job.output.comments && tj.ops[m.op]) {
      lines.push(`(${ascii(opName(tj.ops[m.op]))})`);
      lastOp = m.op;
    }
    if (arcs && m.g === 1) {
      const a = fitArc(moves, i);
      if (a) {
        const p0 = moves[i - 1];
        const word = a.cw ? 'G2' : 'G3';
        let s = `${word} X${fmt(a.end.x - ox)} Y${fmt(a.end.y - oy)} I${fmt(a.cx - p0.x)} J${fmt(a.cy - p0.y)}`;
        if (a.end.f !== pf) { s += ` F${Math.round(a.end.f)}`; pf = a.end.f; }
        lines.push(s);
        pg = -1; px = a.end.x; py = a.end.y;
        i = a.endIndex;
        continue;
      }
    }
    let s = '';
    const g = m.g;
    if (g !== pg) s += g === 0 ? 'G0' : 'G1';
    if (Number.isNaN(px) || Math.abs(m.x - px) > 5e-4) s += ` X${fmt(m.x - ox)}`;
    if (Number.isNaN(py) || Math.abs(m.y - py) > 5e-4) s += ` Y${fmt(m.y - oy)}`;
    if (Math.abs(m.z - pz) > 5e-4) s += ` Z${fmt(m.z - oz)}`;
    if (g === 1 && m.f !== pf) { s += ` F${Math.round(m.f)}`; pf = m.f; }
    s = s.trim();
    if (!s || s === 'G0' || s === 'G1') continue;
    lines.push(s);
    pg = g; px = m.x; py = m.y; pz = m.z;
  }
  void first; void last;
}

function opName(op) {
  const n = { facing: 'FACING', outside: 'PROFILE OUTSIDE', inside: 'PROFILE INSIDE', pocket: 'POCKET', drill: 'DRILL', spot: 'SPOT', engrave: 'ENGRAVE', rough3d: '3D ROUGH', finish3d: '3D FINISH' }[op.type] || op.type;
  return n;
}

function footer(lines, project) {
  const job = project.job;
  const { ox, oy } = originOffset(job);
  lines.push('M5');
  if (job.output.endMove === 'origin') lines.push('G0 X0 Y0');
  else if (job.output.endMove === 'back') lines.push(`G0 X${fmt(0 - ox)} Y${fmt(job.stock.h + 20 - oy)}`);
  lines.push('M30');
}

function finish(lines, name, job) {
  let ls = lines;
  if (job.output.lineNumbers) ls = lines.map((l, i) => `N${(i + 1) * 10} ${l}`);
  ls.push('%');
  return { name, text: ls.join('\r\n') + '\r\n', lines: ls.length };
}

// 連続する XY 平面上の G1 を円弧 (G2/G3) にまとめる (Z 一定のときのみ)
function fitArc(moves, i) {
  const p0 = moves[i - 1];
  if (!p0 || Number.isNaN(p0.x)) return null;
  const tol = 0.004;
  let best = null;
  let j = i + 2;
  const z = p0.z;
  if (Math.abs(moves[i].z - z) > 1e-6) return null;
  for (; j < moves.length; j++) {
    const m = moves[j];
    if (m.g !== 1 || Math.abs(m.z - z) > 1e-6 || m.f !== moves[i].f || m.op !== moves[i].op) break;
    const mid = moves[Math.floor((i + j) / 2)];
    const c = circum(p0, mid, m);
    if (!c || c.r > 500 || c.r < 0.2) break;
    let ok = true;
    let cw = null;
    for (let k = i; k <= j; k++) {
      const q = moves[k];
      if (Math.abs(Math.hypot(q.x - c.x, q.y - c.y) - c.r) > tol) { ok = false; break; }
      const a = moves[k - 1];
      const cr = (a.x - c.x) * (q.y - c.y) - (a.y - c.y) * (q.x - c.x);
      const d = cr < 0;
      if (cw === null) cw = d; else if (cw !== d) { ok = false; break; }
      // 中点も円上にあるか (弦の誤差)
      const mx = (a.x + q.x) / 2, my = (a.y + q.y) / 2;
      if (Math.abs(Math.hypot(mx - c.x, my - c.y) - c.r) > tol * 2) { ok = false; break; }
    }
    if (!ok) break;
    // 角度合計 < 180° に制限 (Mach3 の円弧の曖昧さ回避)
    const a0 = Math.atan2(p0.y - c.y, p0.x - c.x), a1 = Math.atan2(m.y - c.y, m.x - c.x);
    let sweep = cw ? a0 - a1 : a1 - a0;
    while (sweep < 0) sweep += Math.PI * 2;
    if (sweep > Math.PI * 0.95) break;
    best = { cx: c.x, cy: c.y, cw, end: m, endIndex: j };
  }
  return best && best.endIndex - i >= 3 ? best : null;
}

function circum(a, b, c) {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a.x * a.x + a.y * a.y, b2 = b.x * b.x + b.y * b.y, c2 = c.x * c.x + c.y * c.y;
  const x = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const y = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  return { x, y, r: Math.hypot(a.x - x, a.y - y) };
}
