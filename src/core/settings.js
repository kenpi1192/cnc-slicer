// ジョブ設定 (プロジェクト全体の設定) と、そこから導かれる値
import { MACHINES, DEFAULT_TOOLS, MATERIALS, materialCut } from './presets.js';

export function defaultJob() {
  return {
    machine: { ...MACHINES['LY-2030'] },
    material: 'alu',
    stock: { w: 120, h: 80, t: 3, auto: true, margin: 6 },
    origin: { xy: 'lowerleft', z: 'top' },   // xy: lowerleft | center | upperleft,  z: top | bottom
    tools: DEFAULT_TOOLS.map(t => ({ ...t })),
    toolId: 'em3',          // メイン工具
    autoTool: true,         // 小さい穴などに細い工具を自動で使う
    autoOrient: true,       // 斜めの STL を一番広い面を下にして置き直す
    cutOverrides: {},       // toolId -> {rpm, feed, plunge, doc, ...} 手動変更分
    strategy: {
      direction: 'climb',   // climb (ダウンカット) | conventional (アップカット)
      entry: 'ramp',        // ramp | plunge
      rampAngle: 0,         // 0 = 材料から自動
      stepoverPct: 0,       // 0 = 材料から自動 (%)
      finishAllowance: -1,  // -1 = 材料から自動 (mm)
      finishPass: true,
      overcut: 0.2,         // 貫通時に捨て板へ切り込む量 mm
      smallHole: 'spot',    // 工具より小さい穴: spot (位置マーク) | none
      spotDepth: 0.5,
      peck: 0,              // 穴あけペック量 0 = 自動
      clearSmallHoles: true, // 小さい抜き穴は中まで削る (抜きカスを残さない)
      topSkin: -1,          // 上面の 1 パス目の切込み mm (-1 = 材料から自動, 0 = しない)
    },
    heights: { auto: true, retract: 3, safe: 15 },  // 素材上面からの高さ
    tabs: { enabled: true, count: 0, width: 4, height: 0 },   // count 0 = 自動, height 0 = 材料から自動
    facing: { enabled: false, depth: 0.2 },
    finish3d: { strategy: 'both', stepoverPct: 15, stepdown: 0.5 },
    output: { split: 'file', arcs: false, lineNumbers: false, spindleWait: 3, endMove: 'origin', comments: true },
  };
}

export function getTool(job, id) {
  return job.tools.find(t => t.id === id) || job.tools[0];
}

// 材料プリセット + 手動上書き
export function getCut(job, tool) {
  const mat = MATERIALS[job.material] || MATERIALS.alu;
  const base = materialCut(job.material, tool.diameter);
  const o = job.cutOverrides[tool.id] || {};
  const c = { ...base, ...o };
  const s = job.strategy;
  c.stepover = (s.stepoverPct > 0 ? s.stepoverPct / 100 : mat.stepover) * tool.diameter;
  c.finish = s.finishAllowance >= 0 ? s.finishAllowance : mat.finish;
  c.rampAngle = s.rampAngle > 0 ? s.rampAngle : mat.ramp;
  c.rpm = Math.min(job.machine.maxRpm, Math.max(job.machine.minRpm, c.rpm));
  c.feed = Math.min(job.machine.maxFeed, c.feed);
  c.plunge = Math.min(c.feed, c.plunge);
  c.doc = Math.max(0.05, Math.min(c.doc, tool.fluteLength));
  const skin = s.topSkin >= 0 ? s.topSkin : (mat.skin || 0);
  c.skinDoc = skin > 0 && skin < c.doc ? Math.max(0.01, skin) : 0;
  c.chipload = c.feed / (c.rpm * tool.flutes);
  return c;
}

// 退避高さ (自動): 素材上面 + 余裕。板厚が厚いほど少し高く。
export function getHeights(job) {
  const t = job.stock.t;
  if (!job.heights.auto) {
    const retract = Math.max(0.5, job.heights.retract);
    return { retract, safe: Math.max(retract, job.heights.safe) };
  }
  const retract = Math.round((2 + Math.min(3, t * 0.15)) * 10) / 10;
  // 安全高さは Z ストロークを超えないように
  const room = Math.max(5, job.machine.z - t - 5);
  const safe = Math.min(room, Math.max(10, retract + 7));
  return { retract, safe };
}

export function tabHeight(job) {
  if (job.tabs.height > 0) return job.tabs.height;
  const m = MATERIALS[job.material] || MATERIALS.alu;
  return Math.min(m.tab, job.stock.t * 0.5);
}

export function materialInfo(job) {
  return MATERIALS[job.material] || MATERIALS.alu;
}
