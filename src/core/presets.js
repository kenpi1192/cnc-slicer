// 機械・工具・材料のプリセット
// 数値はホビー用ルーター (LY-2030 / 3020 クラス, 剛性低め) 向けの控えめな初期値。
// 実際の加工で様子を見ながら調整してください。

export const MACHINES = {
  'LY-2030': {
    id: 'LY-2030', name: 'LY-2030 (X200 × Y300)',
    x: 200, y: 300, z: 60,        // 加工範囲 mm
    maxRpm: 24000, minRpm: 6000,
    maxFeed: 2000,
    rapid: 1500,
  },
  'LY-3020': {
    id: 'LY-3020', name: 'LY-3020 (X300 × Y200)',
    x: 300, y: 200, z: 60,        // 加工範囲 mm
    maxRpm: 24000, minRpm: 6000,  // スピンドル (VFD 付き 800W/1.5kW 想定)
    maxFeed: 2000,                // G1 の上限 mm/min
    rapid: 1500,                  // G0 の実速度 (時間見積り用) mm/min
  },
};

// 2枚刃フラットエンドミル (超硬) — fluteLength は刃長
export const DEFAULT_TOOLS = [
  { id: 'em2', name: '2mm 2枚刃フラット', diameter: 2, flutes: 2, fluteLength: 6 },
  { id: 'em3', name: '3mm 2枚刃フラット', diameter: 3, flutes: 2, fluteLength: 8 },
  { id: 'em4', name: '4mm 2枚刃フラット', diameter: 4, flutes: 2, fluteLength: 11 },
];

// 各材料: 直径ごとの {rpm, feed(送り), plunge(切り込み速度), doc(1回の切込み深さ)}
// stepover: ポケットの横送り (工具径比), finish: 仕上げ代 mm, ramp: ランプ角 deg, tab: タブ高さ mm
// skin: 上面の硬い層 (アルマイト等) を抜く 1 パス目の切込み mm (無い材料は 0)
export const MATERIALS = {
  alu: {
    name: 'アルミ (A5052 / A2017)', en: 'ALUMINUM', color: '#c9ced4',
    stepover: 0.35, finish: 0.1, ramp: 2, tab: 0.6,
    skin: 0.1,   // 上面 (アルマイト層) の 1 パス目だけこの深さにする mm
    table: {
      2: { rpm: 18000, feed: 250, plunge: 40, doc: 0.25 },
      3: { rpm: 16000, feed: 350, plunge: 50, doc: 0.4 },
      4: { rpm: 15000, feed: 450, plunge: 60, doc: 0.5 },
    },
    note: '切削油 (アルコール/WD-40等) を少量つけると溶着しにくくなります。',
  },
  acrylic: {
    name: 'アクリル (キャスト)', en: 'ACRYLIC', color: '#bfe6ef',
    stepover: 0.45, finish: 0.15, ramp: 4, tab: 0.8,
    table: {
      2: { rpm: 16000, feed: 600, plunge: 150, doc: 0.8 },
      3: { rpm: 15000, feed: 800, plunge: 200, doc: 1.2 },
      4: { rpm: 14000, feed: 1000, plunge: 250, doc: 1.5 },
    },
    note: '溶けて刃に巻き付く場合は回転数を下げるか送りを上げてください。',
  },
  pc: {
    name: 'ポリカーボネート', en: 'POLYCARBONATE', color: '#d9e8f2',
    stepover: 0.45, finish: 0.15, ramp: 4, tab: 0.8,
    table: {
      2: { rpm: 14000, feed: 500, plunge: 150, doc: 0.6 },
      3: { rpm: 13000, feed: 700, plunge: 200, doc: 1.0 },
      4: { rpm: 12000, feed: 900, plunge: 250, doc: 1.2 },
    },
  },
  pom: {
    name: 'POM (ジュラコン)', en: 'POM', color: '#f2f2ee',
    stepover: 0.45, finish: 0.15, ramp: 4, tab: 0.8,
    table: {
      2: { rpm: 15000, feed: 600, plunge: 150, doc: 0.8 },
      3: { rpm: 15000, feed: 900, plunge: 200, doc: 1.2 },
      4: { rpm: 14000, feed: 1100, plunge: 250, doc: 1.5 },
    },
  },
  mdf: {
    name: 'MDF', en: 'MDF', color: '#b08a5a',
    stepover: 0.5, finish: 0.2, ramp: 5, tab: 1.5,
    table: {
      2: { rpm: 18000, feed: 900, plunge: 250, doc: 1.5 },
      3: { rpm: 18000, feed: 1200, plunge: 300, doc: 2.5 },
      4: { rpm: 18000, feed: 1500, plunge: 350, doc: 3.0 },
    },
    note: '粉塵が多いので集塵してください。',
  },
  wood: {
    name: '木材・合板 (ベニヤ)', en: 'WOOD', color: '#d6b07a',
    stepover: 0.5, finish: 0.2, ramp: 5, tab: 1.5,
    table: {
      2: { rpm: 18000, feed: 800, plunge: 250, doc: 1.2 },
      3: { rpm: 18000, feed: 1100, plunge: 300, doc: 2.0 },
      4: { rpm: 18000, feed: 1400, plunge: 350, doc: 2.5 },
    },
  },
  pvc: {
    name: '塩ビ / ABS', en: 'PVC_ABS', color: '#9aa4ad',
    stepover: 0.45, finish: 0.15, ramp: 4, tab: 0.8,
    table: {
      2: { rpm: 14000, feed: 600, plunge: 150, doc: 0.8 },
      3: { rpm: 13000, feed: 800, plunge: 200, doc: 1.2 },
      4: { rpm: 12000, feed: 1000, plunge: 250, doc: 1.5 },
    },
  },
  cfrp: {
    name: 'CFRP / GFRP 板', en: 'CFRP', color: '#2b2d31',
    stepover: 0.35, finish: 0.1, ramp: 2, tab: 0.5,
    table: {
      2: { rpm: 18000, feed: 300, plunge: 60, doc: 0.5 },
      3: { rpm: 18000, feed: 400, plunge: 80, doc: 0.7 },
      4: { rpm: 18000, feed: 500, plunge: 100, doc: 0.8 },
    },
    note: '粉塵は有害です。必ず集塵・マスク着用。工具の摩耗が早いです。',
  },
};

// 直径がテーブルに無い工具は近い直径から補間
export function materialCut(materialId, diameter) {
  const m = MATERIALS[materialId] || MATERIALS.alu;
  const ds = Object.keys(m.table).map(Number).sort((a, b) => a - b);
  if (m.table[diameter]) return { ...m.table[diameter] };
  if (diameter <= ds[0]) return scale(m.table[ds[0]], diameter / ds[0]);
  if (diameter >= ds[ds.length - 1]) return scale(m.table[ds[ds.length - 1]], diameter / ds[ds.length - 1]);
  for (let i = 0; i < ds.length - 1; i++) {
    if (diameter > ds[i] && diameter < ds[i + 1]) {
      const t = (diameter - ds[i]) / (ds[i + 1] - ds[i]);
      const a = m.table[ds[i]], b = m.table[ds[i + 1]];
      const r = {};
      for (const k of Object.keys(a)) r[k] = a[k] + (b[k] - a[k]) * t;
      return roundCut(r);
    }
  }
  return { ...m.table[ds[0]] };
}

function scale(c, k) {
  return roundCut({ rpm: c.rpm, feed: c.feed * Math.min(1.5, Math.max(0.4, k)), plunge: c.plunge * Math.min(1.5, Math.max(0.4, k)), doc: c.doc * Math.min(1.5, Math.max(0.4, k)) });
}
function roundCut(c) {
  return { rpm: Math.round(c.rpm / 500) * 500, feed: Math.round(c.feed / 10) * 10, plunge: Math.round(c.plunge / 5) * 5, doc: Math.round(c.doc * 100) / 100 };
}
