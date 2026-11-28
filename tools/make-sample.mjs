// サンプル DXF (ロボット用ブラケット風プレート) を生成
import { writeFileSync } from 'node:fs';
const out = ['0','SECTION','2','HEADER','9','$INSUNITS','70','4','0','ENDSEC','0','SECTION','2','ENTITIES'];
const ent = (type, layer, kv) => { out.push('0', type, '8', layer); for (const [k, v] of kv) out.push(String(k), String(v)); };
const line = (l, x1, y1, x2, y2) => ent('LINE', l, [[10, x1], [20, y1], [11, x2], [21, y2]]);
const arc = (l, cx, cy, r, a0, a1) => ent('ARC', l, [[10, cx], [20, cy], [40, r], [50, a0], [51, a1]]);
const circle = (l, cx, cy, r) => ent('CIRCLE', l, [[10, cx], [20, cy], [40, r]]);
// 外形: 角R5 の 80x50 板
const W = 80, H = 50, R = 5;
line('0', R, 0, W - R, 0); arc('0', W - R, R, R, 270, 360);
line('0', W, R, W, H - R); arc('0', W - R, H - R, R, 0, 90);
line('0', W - R, H, R, H); arc('0', R, H - R, R, 90, 180);
line('0', 0, H - R, 0, R); arc('0', R, R, R, 180, 270);
// M3 用 φ3.0 穴 ×4 (3mm 工具で突き)
for (const [x, y] of [[6, 6], [74, 6], [74, 44], [6, 44]]) circle('0', x, y, 1.5);
// 軸受け φ10 穴 (ヘリカル)
circle('0', 40, 25, 5);
// 長穴 (LWPOLYLINE + bulge)
ent('LWPOLYLINE', '0', [[90, 4], [70, 1], [10, 18], [20, 12], [42, 0], [10, 28], [20, 12], [42, 1], [10, 28], [20, 18], [42, 0], [10, 18], [20, 18], [42, 1]]);
// φ1.6 の小穴 (位置マーク)
circle('0', 60, 12, 0.8);
// ポケット (レイヤー名で深さ指定)
ent('LWPOLYLINE', 'POCKET_1.5', [[90, 4], [70, 1], [10, 55], [20, 30], [10, 70], [20, 30], [10, 70], [20, 42], [10, 55], [20, 42]]);
out.push('0', 'ENDSEC', '0', 'EOF');
writeFileSync(new URL('../samples/bracket.dxf', import.meta.url), out.join('\n'));
console.log('samples/bracket.dxf written');
writeFileSync(new URL('../src/ui/sample.js', import.meta.url), `// 自動生成 (tools/make-sample.mjs)\nexport const SAMPLE_DXF = ${JSON.stringify(out.join('\n'))};\n`);
console.log('src/ui/sample.js written');
