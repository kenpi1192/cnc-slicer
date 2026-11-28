// SVG 読み込み (three.js の SVGLoader を利用、ブラウザ専用)
import { SVGLoader } from 'three/examples/jsm/loaders/SVGLoader.js';
import { chainPaths } from './chain.js';

function toMM(str) {
  if (!str) return null;
  const m = /^\s*([\d.+-eE]+)\s*(mm|cm|in|px|pt)?\s*$/.exec(str);
  if (!m) return null;
  const v = parseFloat(m[1]);
  switch (m[2]) {
    case 'mm': return v;
    case 'cm': return v * 10;
    case 'in': return v * 25.4;
    case 'pt': return v * 25.4 / 72;
    default: return v * 25.4 / 96;
  }
}

export function parseSVG(text) {
  const loader = new SVGLoader();
  const data = loader.parse(text);
  const svg = data.xml.documentElement || data.xml;
  // 単位換算: width(mm) / viewBox 幅
  let scale = 25.4 / 96;
  const vb = (svg.getAttribute && svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  const wmm = toMM(svg.getAttribute && svg.getAttribute('width'));
  if (vb.length === 4 && vb[2] > 0 && wmm) scale = wmm / vb[2];
  else if (vb.length === 4 && vb[2] > 0 && !wmm) scale = 25.4 / 96;
  const items = [];
  for (const sp of data.paths) {
    for (const sub of sp.subPaths) {
      const pts = sub.getPoints(32).map(v => [v.x * scale, -v.y * scale]);
      if (pts.length < 2) continue;
      const first = pts[0], last = pts[pts.length - 1];
      const closed = sub.autoClose || Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.01;
      items.push({ pts, closed, layer: (sp.userData && sp.userData.node && sp.userData.node.id) || 'svg' });
    }
  }
  return chainPaths(items, 0.02);
}
