// メイン UI
import { defaultJob, getTool, getCut, getHeights, tabHeight, materialInfo } from '../core/settings.js';
import { MATERIALS, MACHINES, materialCut } from '../core/presets.js';
import { parseDXF } from '../import/dxf.js';
import { parseSVG } from '../import/svg.js';
import { parseSTL, rotateTris, autoOrient, normalizeTris } from '../import/stl.js';
import { parse3MF } from '../import/threemf.js';
import { partFrom2D, partFromSTL, rebuildSTLFeatures, FEATURE_TYPES, allowedTypes, instanceSize, uid, classifyCircle } from '../core/features.js';
import { plan } from '../core/planner.js';
import { buildTapFiles } from '../core/gcode.js';
import { StockSim } from '../core/simulate.js';
import { circleLoop } from '../core/geom.js';
import { Viewer, SimView } from '../view/viewer.js';
import { SAMPLE_DXF } from './sample.js';

const $ = (s) => document.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'html') e.innerHTML = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
};
const fmtMin = (m) => { const s = Math.round(m * 60); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const fmtDur = (m) => m < 60 ? `${Math.ceil(m)} 分` : `${Math.floor(m / 60)} 時間 ${Math.round(m % 60)} 分`;
const r2 = (v) => Math.round(v * 100) / 100;

const LS_KEY = 'cncslicer.job.v1';

const state = {
  project: { name: 'job', job: loadJob(), parts: [] },
  selected: null,
  mode: 'prepare',
  result: null,
  dirty: true,
  cutTool: null,
  closed: JSON.parse(localStorage.getItem('cncslicer.closed') || '{"機械":true,"書き出し":true,"3D 加工":true,"面出し":true}'),
  showAllFeats: {},
  sim: null,
};
const P = () => state.project;
const J = () => state.project.job;

function loadJob() {
  const d = defaultJob();
  try {
    const s = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
    if (s) {
      if (s.machine && !s.machine.id) delete s.machine; // v0.1 の保存設定 → 新しい機械プリセットを使う
      return deepMerge(d, s);
    }
  } catch (_) { /* ignore */ }
  return d;
}
function deepMerge(a, b) {
  for (const k of Object.keys(b)) {
    if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) deepMerge(a[k], b[k]);
    else if (b[k] !== undefined) a[k] = b[k];
  }
  return a;
}
function saveJob() { try { localStorage.setItem(LS_KEY, JSON.stringify(J())); } catch (_) { /* ignore */ } }

let viewer;

export function start() {
  viewer = new Viewer($('#viewport'));
  viewer.pickEnabled = true;
  viewer.onSelect = (ud) => { state.selected = ud ? { partId: ud.partId, inst: ud.inst } : null; renderRight(); refreshParts(); };
  viewer.onDrag = () => {};
  viewer.onDragEnd = (ud, x, y) => {
    const part = P().parts.find(p => p.id === ud.partId);
    if (!part) return;
    part.instances[ud.inst].x = r2(x); part.instances[ud.inst].y = r2(y);
    if (J().stock.auto) fitStock();
    changed(true);
  };
  bindTop();
  bindSim();
  renderAll();
  viewer.view('iso', J());
  runDemoHash();
}

// URL の #demo / #demo-preview / #demo-sim でサンプルを自動表示 (README のスクリーンショット用)
function runDemoHash() {
  const m = /^#demo(?:-(preview|sim))?$/.exec(location.hash);
  if (!m) return;
  loadSample();
  if (!m[1]) return;
  setTimeout(() => {
    slice();
    if (m[1] !== 'sim') return;
    const wait = setInterval(() => {
      if (!state.sim || !state.result) return;
      clearInterval(wait);
      advanceTo(state.sim.total);
      updateSimUI();
      viewer.show('sim', true); viewer.show('stock', false);
      $('#simShowPath').checked = false; viewer.show('path', false);
      $('#toast').classList.add('hidden');
    }, 100);
  }, 100);
}

// ---------- 上部ボタン ----------
function bindTop() {
  $('#btnOpen').onclick = () => $('#fileInput').click();
  $('#fileInput').onchange = (e) => { handleFiles([...e.target.files]); e.target.value = ''; };
  $('#btnSample').onclick = loadSample;
  $('#btnSample2').onclick = loadSample;
  $('#btnShape').onclick = shapeDialog;
  $('#btnHelp').onclick = helpDialog;
  $('#btnSaveProj').onclick = saveProject;
  $('#btnLoadProj').onclick = () => $('#projInput').click();
  $('#projInput').onchange = (e) => { if (e.target.files[0]) loadProject(e.target.files[0]); e.target.value = ''; };
  $('#btnSlice').onclick = () => slice();
  $('#btnExport').onclick = exportTap;
  $('#btnArrange').onclick = () => { arrange(); changed(true); };
  $('#modePrepare').onclick = () => setMode('prepare');
  $('#modePreview').onclick = () => { if (state.dirty || !state.result) slice(); else setMode('preview'); };
  document.querySelectorAll('.viewbar [data-view]').forEach(b => { b.onclick = () => viewer.view(b.dataset.view, J()); });
  // ドラッグ&ドロップ
  let dc = 0;
  window.addEventListener('dragenter', (e) => { e.preventDefault(); dc++; document.body.classList.add('dragging'); });
  window.addEventListener('dragleave', () => { if (--dc <= 0) { dc = 0; document.body.classList.remove('dragging'); } });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault(); dc = 0; document.body.classList.remove('dragging');
    const files = [...e.dataTransfer.files];
    const proj = files.find(f => /\.(cncproj|json)$/i.test(f.name));
    if (proj) loadProject(proj); else handleFiles(files);
  });
  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input, select, textarea')) return;
    if (e.code === 'Space' && state.mode === 'preview') { e.preventDefault(); togglePlay(); }
    if ((e.key === 'Delete' || e.key === 'Backspace') && state.selected && state.mode === 'prepare') { removeInstance(state.selected.partId, state.selected.inst); }
  });
}

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (err ? ' err' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), err ? 6000 : 3000);
}
function busy(on, text) {
  $('#busy').classList.toggle('hidden', !on);
  if (text) $('#busyText').textContent = text;
}

// ---------- 読み込み ----------
async function handleFiles(files) {
  let added = 0;
  for (const f of files) {
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    const name = f.name.replace(/\.[^.]+$/, '');
    try {
      let part;
      if (ext === 'dxf') part = partFrom2D(name, parseDXF(await f.text()), J());
      else if (ext === 'svg') part = partFrom2D(name, parseSVG(await f.text()), J());
      else if (ext === 'stl' || ext === '3mf') {
        // 3MF は中のオブジェクトごとに部品にする
        const meshes = ext === 'stl' ? [{ name, tris: parseSTL(await f.arrayBuffer()) }] : await parse3MF(await f.arrayBuffer());
        let fixed = 0;
        for (const [mi, msh] of meshes.entries()) {
          let tris = ext === '3mf' ? normalizeTris(msh.tris) : msh.tris;
          if (J().autoOrient !== false) {
            const o = autoOrient(tris);
            tris = o.tris;
            if (o.flipped || o.rotatedZ) fixed++;
          }
          const pname = meshes.length > 1 ? `${name}_${msh.name || mi + 1}` : name;
          part = partFromSTL(pname, tris, J());
          if (J().stock.auto && (P().parts.length === 0 || part.height > J().stock.t)) J().stock.t = r2(part.height);
          if (mi < meshes.length - 1) { addPart(part); added++; }
        }
        if (fixed) toast(`${f.name}: 斜めに置かれていた ${meshes.length > 1 ? `${fixed} 個の部品` : 'モデル'}を、一番広い面を底にして置き直しました`);
      } else { toast(`${f.name}: 対応していない形式です (DXF / SVG / STL / 3MF)`, true); continue; }
      addPart(part);
      added++;
      if (part.kind === '2d' && part.features.some(x => x.geom.kind === 'open')) {
        const n = part.features.filter(x => x.geom.kind === 'open').length;
        toast(`${f.name}: 閉じていない線が ${n} 本あります (初期設定は「加工しない」)`);
      }
    } catch (err) {
      console.error(err);
      toast(`${f.name} を読み込めませんでした: ${err.message}`, true);
    }
  }
  if (added) {
    if (P().name === 'job' && files[0]) P().name = files[0].name.replace(/\.[^.]+$/, '');
    arrange();
    changed(true);
    viewer.view('iso', J());
  }
}

function addPart(part) {
  P().parts.push(part);
  state.selected = { partId: part.id, inst: 0 };
}

function loadSample() {
  const part = partFrom2D('サンプル_ブラケット', parseDXF(SAMPLE_DXF), J());
  addPart(part);
  if (P().name === 'job') P().name = 'sample_bracket';
  arrange();
  changed(true);
  viewer.view('iso', J());
}

// ---------- 配置 ----------
function arrange() {
  const job = J();
  const m = job.stock.margin;
  const gap = getTool(job, job.toolId).diameter + 3;
  const items = [];
  for (const p of P().parts) p.instances.forEach((inst, i) => items.push({ p, inst, i, ...instanceSize(p, inst) }));
  if (!items.length) return;
  items.sort((a, b) => b.h - a.h || b.w - a.w);
  const area = items.reduce((s, it) => s + (it.w + gap) * (it.h + gap), 0);
  const maxItemW = Math.max(...items.map(it => it.w));
  const maxW = job.stock.auto ? Math.min(Math.max(maxItemW, job.machine.x - 2 * m), Math.max(maxItemW, Math.sqrt(area) * 1.35)) : Math.max(maxItemW, job.stock.w - 2 * m);
  let x = m, y = m, rowH = 0;
  for (const it of items) {
    if (x > m && x + it.w > m + maxW + 1e-6) { x = m; y += rowH + gap; rowH = 0; }
    it.inst.x = r2(x); it.inst.y = r2(y);
    x += it.w + gap; rowH = Math.max(rowH, it.h);
  }
  if (job.stock.auto) fitStock();
}

function fitStock() {
  const job = J();
  const m = job.stock.margin;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of P().parts) for (const inst of p.instances) {
    const s = instanceSize(p, inst);
    x0 = Math.min(x0, inst.x); y0 = Math.min(y0, inst.y); x1 = Math.max(x1, inst.x + s.w); y1 = Math.max(y1, inst.y + s.h);
  }
  if (!Number.isFinite(x0)) return;
  const dx = m - x0, dy = m - y0;
  for (const p of P().parts) for (const inst of p.instances) { inst.x = r2(inst.x + dx); inst.y = r2(inst.y + dy); }
  job.stock.w = Math.ceil(x1 - x0 + 2 * m);
  job.stock.h = Math.ceil(y1 - y0 + 2 * m);
}

function removeInstance(partId, ii) {
  const p = P().parts.find(x => x.id === partId);
  if (!p) return;
  if (p.instances.length > 1) p.instances.splice(ii, 1);
  else P().parts = P().parts.filter(x => x.id !== partId);
  state.selected = null;
  if (J().stock.auto) fitStock();
  changed(true);
}

function setCopies(part, n) {
  n = Math.max(1, Math.min(200, Math.round(n)));
  while (part.instances.length < n) { const l = part.instances[part.instances.length - 1]; part.instances.push({ ...l }); }
  part.instances.length = n;
  arrange();
  changed(true);
}

// ---------- 変更通知 ----------
function changed(geometry = false) {
  state.dirty = true;
  saveJob();
  if (state.mode === 'preview') setMode('prepare');
  $('#btnExport').disabled = true;
  if (geometry) refreshScene(); else refreshStock();
  renderLeft();
  renderRight();
  $('#empty').classList.toggle('hidden', P().parts.length > 0);
}
function refreshStock() {
  viewer.setStock(J(), materialInfo(J()).color, state.mode === 'prepare' ? 0.35 : 0.12);
}
function refreshParts() { viewer.setParts(P(), state.selected); }
function refreshScene() {
  viewer.setMachine(J());
  const mn = document.querySelector('#machineName');
  if (mn) mn.textContent = `${J().machine.id && J().machine.id !== 'custom' ? J().machine.id : `${J().machine.x}×${J().machine.y}`} / Mach3`;
  refreshStock();
  refreshParts();
}
function renderAll() {
  refreshScene();
  renderLeft();
  renderRight();
  $('#empty').classList.toggle('hidden', P().parts.length > 0);
}

// ---------- 左パネル (設定) ----------
function section(title, rows, badge) {
  const closed = !!state.closed[title];
  const s = h('div', { class: 'sec' + (closed ? ' closed' : '') },
    h('h3', { onclick: () => { state.closed[title] = !state.closed[title]; localStorage.setItem('cncslicer.closed', JSON.stringify(state.closed)); s.classList.toggle('closed'); } }, title, badge ? h('span', { class: 'badge' }, badge) : null),
    h('div', { class: 'body' }, rows));
  return s;
}
function numRow(label, value, onSet, opt = {}) {
  const inp = h('input', { type: 'number', value: value == null ? '' : r2(value), step: opt.step || 'any', min: opt.min, max: opt.max, disabled: opt.disabled, title: opt.title });
  inp.onchange = () => { const v = parseFloat(inp.value); if (Number.isFinite(v)) onSet(opt.min != null ? Math.max(opt.min, v) : v); };
  return h('div', { class: 'row' + (opt.overridden ? ' overridden' : ''), title: opt.title || '' }, h('label', {}, label), h('div', { class: 'ctl' }, inp, h('span', { class: 'unit' }, opt.unit || '')));
}
function selRow(label, value, options, onSet, opt = {}) {
  const s = h('select', { disabled: opt.disabled }, options.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value) }, t)));
  s.onchange = () => onSet(s.value);
  return h('div', { class: 'row', title: opt.title || '' }, h('label', {}, label), h('div', { class: 'ctl' }, s, opt.unit !== undefined ? h('span', { class: 'unit' }, opt.unit) : null));
}
function chkRow(label, value, onSet, opt = {}) {
  const c = h('input', { type: 'checkbox', checked: !!value });
  c.onchange = () => onSet(c.checked);
  return h('div', { class: 'row', title: opt.title || '' }, h('label', {}, label), h('div', { class: 'ctl' }, c, h('span', { class: 'unit' })));
}

function renderLeft() {
  const job = J();
  const L = $('#left');
  const scroll = L.scrollTop;
  L.innerHTML = '';
  const set = (fn, geo = false) => (v) => { fn(v); changed(geo); };
  const mat = materialInfo(job);
  const H = getHeights(job);

  // 素材
  L.append(section('素材と板厚', [
    selRow('材料', job.material, Object.entries(MATERIALS).map(([k, m]) => [k, m.name]), set(v => { job.material = v; job.cutOverrides = {}; })),
    numRow('板厚', job.stock.t, set(v => { job.stock.t = v; }, true), { unit: 'mm', min: 0.1, step: 0.1 }),
    chkRow('素材サイズを自動', job.stock.auto, set(v => { job.stock.auto = v; if (v) fitStock(); }, true), { title: '部品の大きさ + 余白 で素材サイズを決めます' }),
    job.stock.auto ? numRow('周りの余白', job.stock.margin, set(v => { job.stock.margin = v; fitStock(); }, true), { unit: 'mm', min: 0 }) : null,
    numRow('幅 (X)', job.stock.w, set(v => { job.stock.w = v; }, true), { unit: 'mm', min: 1, disabled: job.stock.auto }),
    numRow('奥行 (Y)', job.stock.h, set(v => { job.stock.h = v; }, true), { unit: 'mm', min: 1, disabled: job.stock.auto }),
    chkRow('STL / 3MF を自動で寝かせる', job.autoOrient !== false, set(v => { job.autoOrient = v; }), { title: '斜めや縦に置かれた STL を、一番広い平らな面を下にして読み込みます' }),
    mat.note ? h('div', { class: 'note' }, mat.note) : null,
  ]));

  // 工具
  const toolOpts = job.tools.map(t => [t.id, t.name]);
  L.append(section('工具', [
    selRow('メイン工具', job.toolId, toolOpts, set(v => { job.toolId = v; state.cutTool = v; })),
    chkRow('小さい穴は細い工具を自動で使う', job.autoTool, set(v => { job.autoTool = v; }), { title: 'メイン工具が入らない穴・ポケットに、より細い工具を自動で割り当てます (工具交換が発生します)' }),
    h('div', { class: 'row' }, h('span', { class: 'help' }, '2/3/4mm の 2枚刃フラット (超硬) が初期登録済み'), h('button', { class: 'small', onclick: toolsDialog }, '工具の管理')),
  ]));

  // 加工条件
  if (!state.cutTool || !job.tools.find(t => t.id === state.cutTool)) state.cutTool = job.toolId;
  const ct = getTool(job, state.cutTool);
  const cut = getCut(job, ct);
  const base = materialCut(job.material, ct.diameter);
  const ov = job.cutOverrides[ct.id] || {};
  const setCut = (k) => (v) => { job.cutOverrides[ct.id] = { ...(job.cutOverrides[ct.id] || {}), [k]: v }; changed(); };
  const chipCls = cut.chipload < 0.005 ? 'chip-warn' : cut.chipload > 0.06 ? 'chip-warn' : 'chip-ok';
  L.append(section('加工条件', [
    h('div', { class: 'tabs2' }, job.tools.map(t => h('button', { class: t.id === ct.id ? 'on' : '', onclick: () => { state.cutTool = t.id; renderLeft(); } }, `φ${t.diameter}`))),
    numRow('回転数 S', cut.rpm, setCut('rpm'), { unit: 'rpm', step: 500, min: 0, overridden: ov.rpm != null, title: `材料の推奨: ${base.rpm} rpm` }),
    numRow('送り速度 F', cut.feed, setCut('feed'), { unit: 'mm/min', step: 10, min: 1, overridden: ov.feed != null, title: `材料の推奨: ${base.feed} mm/min` }),
    numRow('切り込み速度', cut.plunge, setCut('plunge'), { unit: 'mm/min', step: 5, min: 1, overridden: ov.plunge != null, title: `Z 方向に下がるときの速度 (推奨 ${base.plunge})` }),
    numRow('1回の切込み深さ', cut.doc, setCut('doc'), { unit: 'mm', step: 0.05, min: 0.05, overridden: ov.doc != null, title: `推奨 ${base.doc} mm` }),
    h('div', { class: 'row' }, h('label', {}, '1刃あたりの送り'), h('span', { class: chipCls + ' mono' }, `${cut.chipload.toFixed(4)} mm/刃`)),
    Object.keys(ov).length ? h('div', { class: 'row' }, h('span', { class: 'help' }, '黄色 = 手動で変更した値'), h('button', { class: 'small', onclick: () => { delete job.cutOverrides[ct.id]; changed(); } }, '推奨値に戻す')) : h('div', { class: 'help' }, '材料と工具から自動で入っています。数値を変えると上書きされます。'),
  ], `φ${ct.diameter}`));

  // 加工方法
  const s = job.strategy;
  L.append(section('加工方法', [
    selRow('切削方向', s.direction, [['climb', 'ダウンカット (推奨)'], ['conventional', 'アップカット']], set(v => { s.direction = v; })),
    selRow('進入方法', s.entry, [['ramp', 'ランプ (斜めに入る)'], ['plunge', '垂直に突っ込む']], set(v => { s.entry = v; })),
    s.entry === 'ramp' ? numRow('ランプ角度', cut.rampAngle, set(v => { s.rampAngle = v; }), { unit: '°', min: 0.5, max: 30, step: 0.5, overridden: s.rampAngle > 0 }) : null,
    numRow('ポケットの横送り', cut.stepover / ct.diameter * 100, set(v => { s.stepoverPct = Math.min(90, Math.max(5, v)); }), { unit: '% 工具径', step: 5, overridden: s.stepoverPct > 0 }),
    chkRow('仕上げパスを入れる', s.finishPass, set(v => { s.finishPass = v; }), { title: '最後に壁を薄く削って寸法と面をきれいにします' }),
    s.finishPass ? numRow('仕上げ代', cut.finish, set(v => { s.finishAllowance = Math.max(0, v); }), { unit: 'mm', step: 0.05, overridden: s.finishAllowance >= 0 }) : null,
    chkRow('上面だけ浅く切り込む (アルマイト等)', cut.skinDoc > 0 || s.topSkin > 0, set(v => { s.topSkin = v ? (materialInfo(job).skin || 0.1) : 0; }), { title: '素材の上面から削り始める 1 パス目だけ切込みを浅くします。アルマイトなど硬い表面層で工具に負担がかかるのを防ぎます (アルミは初期値で ON)' }),
    (cut.skinDoc > 0 || s.topSkin > 0) ? numRow('上面 1 パス目の切込み', s.topSkin >= 0 ? s.topSkin : (materialInfo(job).skin || 0), set(v => { s.topSkin = Math.max(0.01, v); }), { unit: 'mm', step: 0.02, min: 0.01, overridden: s.topSkin >= 0, title: `2 パス目以降は通常の切込み (${cut.doc} mm)。通常の切込みより浅いときだけ効きます` }) : null,
    numRow('貫通時の切り込み', s.overcut, set(v => { s.overcut = Math.max(0, v); }), { unit: 'mm', step: 0.05, title: '抜き加工で捨て板に食い込ませる量' }),
  ]));

  // タブ
  L.append(section('タブ (固定用の残し)', [
    chkRow('外周カットにタブを付ける', job.tabs.enabled, set(v => { job.tabs.enabled = v; })),
    job.tabs.enabled ? numRow('数 (0 = 自動)', job.tabs.count, set(v => { job.tabs.count = Math.round(Math.max(0, v)); }), { unit: '個', step: 1, min: 0 }) : null,
    job.tabs.enabled ? numRow('幅', job.tabs.width, set(v => { job.tabs.width = v; }), { unit: 'mm', step: 0.5, min: 0.5 }) : null,
    job.tabs.enabled ? numRow('高さ', tabHeight(job), set(v => { job.tabs.height = v; }), { unit: 'mm', step: 0.1, min: 0.1, overridden: job.tabs.height > 0 }) : null,
  ]));

  // 穴
  L.append(section('穴', [
    selRow('工具より小さい穴', s.smallHole, [['spot', '位置マーク (後でドリル)'], ['none', '加工しない']], set(v => { s.smallHole = v; reclassifyCircles(); }, true)),
    numRow('位置マークの深さ', s.spotDepth, set(v => { s.spotDepth = v; }), { unit: 'mm', step: 0.1, min: 0.05 }),
    chkRow('小さな抜き穴は中まで全部削る', s.clearSmallHoles, set(v => { s.clearSmallHoles = v; }), { title: '工具径の 4 倍以下の穴は、切りくず (中の抜きカス) が飛ばないように全部削ります' }),
    numRow('突き加工のペック量 (0=自動)', s.peck, set(v => { s.peck = Math.max(0, v); }), { unit: 'mm', step: 0.1 }),
    h('div', { class: 'help' }, '工具径と同じ穴は真下に突いて開けます。大きい穴はらせん状に削ります。'),
  ]));

  // 高さと原点
  L.append(section('高さと原点', [
    chkRow('退避高さを自動', job.heights.auto, set(v => { job.heights.auto = v; })),
    numRow('退避高さ (上面から)', H.retract, set(v => { job.heights.retract = v; }), { unit: 'mm', step: 0.5, disabled: job.heights.auto, title: '部品間の移動で工具を上げる高さ。クランプに当たる場合は上げてください' }),
    numRow('安全高さ (上面から)', H.safe, set(v => { job.heights.safe = v; }), { unit: 'mm', step: 1, disabled: job.heights.auto, title: '開始・終了・工具交換時の高さ' }),
    selRow('XY 原点', job.origin.xy, [['lowerleft', '素材の左下 (手前左)'], ['center', '素材の中心'], ['upperleft', '素材の左上 (奥左)']], set(v => { job.origin.xy = v; })),
    selRow('Z 原点', job.origin.z, [['top', '素材の上面'], ['bottom', '捨て板の面 (素材底)']], set(v => { job.origin.z = v; })),
    h('div', { class: 'help' }, '黄色の点が原点です。Mach3 で工具をここに合わせて「Zero X / Y / Z」してください。'),
  ]));

  L.append(section('面出し', [
    chkRow('最初に上面を面出し', job.facing.enabled, set(v => { job.facing.enabled = v; })),
    job.facing.enabled ? numRow('削る厚さ', job.facing.depth, set(v => { job.facing.depth = Math.max(0.01, v); }), { unit: 'mm', step: 0.05 }) : null,
    h('div', { class: 'help' }, '素材の反りや表面を整えます。面出しした分、他の加工はその面を基準にします。'),
  ]));

  L.append(section('3D 加工', [
    selRow('仕上げ方法', job.finish3d.strategy, [['both', '等高線 + 平行 (推奨)'], ['parallel', '平行 (X方向)'], ['waterline', '等高線のみ']], set(v => { job.finish3d.strategy = v; })),
    numRow('仕上げピッチ', job.finish3d.stepoverPct, set(v => { job.finish3d.stepoverPct = Math.min(80, Math.max(2, v)); }), { unit: '% 工具径', step: 1 }),
    numRow('等高線の間隔', job.finish3d.stepdown, set(v => { job.finish3d.stepdown = Math.max(0.05, v); }), { unit: 'mm', step: 0.05 }),
    h('div', { class: 'help' }, 'STL が斜め面を含むと 3D 加工になります。フラットエンドミルなので曲面には段差が残ります。'),
  ]));

  const o = job.output;
  L.append(section('書き出し', [
    selRow('工具交換', o.split, [['file', '工具ごとに別ファイル (推奨)'], ['single', '1ファイル (M0 で一時停止)']], set(v => { o.split = v; })),
    chkRow('円弧を G2/G3 で出力', o.arcs, set(v => { o.arcs = v; }), { title: 'ファイルが短くなります (Mach3 の IJ モードは Incremental が前提)' }),
    chkRow('行番号 (N) を付ける', o.lineNumbers, set(v => { o.lineNumbers = v; })),
    chkRow('コメントを入れる', o.comments, set(v => { o.comments = v; })),
    numRow('スピンドル起動待ち', o.spindleWait, set(v => { o.spindleWait = Math.max(0, v); }), { unit: '秒', step: 1 }),
    selRow('終了後の移動', o.endMove, [['origin', '原点 X0 Y0 へ'], ['back', '奥へ (素材を取りやすく)'], ['none', '動かない']], set(v => { o.endMove = v; })),
  ]));

  const mc = job.machine;
  L.append(section('機械', [
    selRow('機種', mc.id || 'custom', [...Object.values(MACHINES).map(m => [m.id, m.name]), ['custom', 'カスタム']], set(v => {
      if (MACHINES[v]) job.machine = { ...MACHINES[v] }; else job.machine.id = 'custom';
      if (job.stock.auto) arrange();
    }, true)),
    numRow('X 加工範囲', mc.x, set(v => { mc.x = v; mc.id = 'custom'; }, true), { unit: 'mm' }),
    numRow('Y 加工範囲', mc.y, set(v => { mc.y = v; mc.id = 'custom'; }, true), { unit: 'mm' }),
    numRow('Z ストローク', mc.z, set(v => { mc.z = v; mc.id = 'custom'; }), { unit: 'mm' }),
    numRow('最高回転数', mc.maxRpm, set(v => { mc.maxRpm = v; mc.id = 'custom'; }), { unit: 'rpm', step: 1000 }),
    numRow('最低回転数', mc.minRpm, set(v => { mc.minRpm = v; mc.id = 'custom'; }), { unit: 'rpm', step: 1000 }),
    numRow('最大送り', mc.maxFeed, set(v => { mc.maxFeed = v; mc.id = 'custom'; }), { unit: 'mm/min', step: 100 }),
    numRow('早送り速度 (時間計算用)', mc.rapid, set(v => { mc.rapid = Math.max(100, v); }), { unit: 'mm/min', step: 100 }),
    h('div', { class: 'row' }, h('span'), h('button', { class: 'small', onclick: () => { if (confirm('すべての設定を初期値に戻しますか？')) { state.project.job = defaultJob(); changed(true); } } }, '設定を初期化')),
  ]));
  L.scrollTop = scroll;
}

function reclassifyCircles() {
  for (const p of P().parts) for (const f of p.features) if (f.geom.kind === 'circle' && (f.type === 'spot' || f.type === 'none' || f.type === 'drill' || f.type === 'inside') && !f.userSet) classifyCircle(f, J());
}

// ---------- 右パネル ----------
function renderRight() {
  const R = $('#right');
  const scroll = R.scrollTop;
  R.innerHTML = '';
  if (state.mode === 'preview' && state.result) R.append(resultPanel());
  R.append(partsPanel());
  R.scrollTop = scroll;
}

function partsPanel() {
  const wrap = h('div');
  const parts = P().parts;
  wrap.append(h('div', { class: 'sec' }, h('h3', { style: 'cursor:default' }, `部品 (${parts.reduce((s, p) => s + p.instances.length, 0)})`)));
  if (!parts.length) wrap.append(h('div', { class: 'help', style: 'padding:10px 14px' }, 'まだ部品がありません。DXF / SVG / STL / 3MF を読み込むか、「図形」で作成してください。'));
  const job = J();
  for (const part of parts) {
    const sel = state.selected && state.selected.partId === part.id;
    const kindName = { '2d': '2D', plate: '板もの', '3d': '3D' }[part.kind];
    const card = h('div', { class: 'part' + (sel ? ' sel' : '') });
    card.append(h('div', { class: 'part-head', onclick: () => { state.selected = { partId: part.id, inst: 0 }; renderRight(); refreshParts(); } },
      h('span', { class: `badge k${part.kind}` }, kindName),
      h('span', { class: 'name', title: part.name }, part.name),
      h('button', { class: 'small', title: '90° 回転', onclick: (e) => { e.stopPropagation(); part.instances.forEach(i => { i.rot = ((i.rot || 0) + 90) % 360; }); if (job.stock.auto) arrange(); changed(true); } }, '⟳'),
      h('button', { class: 'small danger', title: '削除', onclick: (e) => { e.stopPropagation(); P().parts = P().parts.filter(x => x !== part); state.selected = null; if (job.stock.auto) fitStock(); changed(true); } }, '✕')));
    const copies = h('input', { type: 'number', value: part.instances.length, min: 1, max: 200, step: 1 });
    copies.onchange = () => setCopies(part, parseInt(copies.value, 10) || 1);
    const inst = part.instances[sel ? Math.min(state.selected.inst, part.instances.length - 1) : 0];
    const ix = h('input', { type: 'number', value: inst.x, step: 0.5 }), iy = h('input', { type: 'number', value: inst.y, step: 0.5 });
    ix.onchange = () => { inst.x = parseFloat(ix.value) || 0; changed(true); };
    iy.onchange = () => { inst.y = parseFloat(iy.value) || 0; changed(true); };
    const sz = instanceSize(part, inst);
    card.append(h('div', { class: 'part-ctl' },
      h('span', {}, `${r2(sz.w)} × ${r2(sz.h)}${part.kind !== '2d' ? ` × ${r2(part.height)}` : ''} mm`),
      h('label', {}, '数量 ', copies),
      h('label', {}, 'X ', ix), h('label', {}, 'Y ', iy)));
    if (part.tris) {
      card.append(h('div', { class: 'part-ctl' }, '向き:',
        h('button', { class: 'small', onclick: () => { part.tris = rotateTris(part.tris, 'x'); rebuildSTLFeatures(part, job); if (job.stock.auto) { job.stock.t = r2(Math.max(job.stock.t, part.height)); arrange(); } changed(true); } }, 'X軸 90°'),
        h('button', { class: 'small', onclick: () => { part.tris = rotateTris(part.tris, 'y'); rebuildSTLFeatures(part, job); if (job.stock.auto) { job.stock.t = r2(Math.max(job.stock.t, part.height)); arrange(); } changed(true); } }, 'Y軸 90°'),
        h('button', { class: 'small', title: '一番広い平らな面を下にして置き直す', onclick: () => { part.tris = autoOrient(part.tris).tris; rebuildSTLFeatures(part, job); if (job.stock.auto) { job.stock.t = r2(part.height); arrange(); } changed(true); } }, '底面を自動'),
        Math.abs(part.height - job.stock.t) > 0.01 ? h('button', { class: 'small', title: '板厚をモデルの高さに合わせる', onclick: () => { job.stock.t = r2(part.height); changed(true); } }, '板厚を合わせる') : null));
    }
    // フィーチャー
    const feats = h('div', { class: 'feats' });
    const list = part.features;
    const limit = state.showAllFeats[part.id] ? list.length : 25;
    list.slice(0, limit).forEach(f => feats.append(featureRow(part, f)));
    if (list.length > limit) feats.append(h('div', { class: 'more', onclick: () => { state.showAllFeats[part.id] = true; renderRight(); } }, `さらに ${list.length - limit} 件を表示`));
    // 一括変更
    const circles = list.filter(f => f.geom.kind === 'circle');
    if (circles.length > 3) {
      const bulk = h('select', {}, h('option', { value: '' }, '丸穴をまとめて…'), ['auto', 'inside', 'drill', 'spot', 'none'].map(t => h('option', { value: t }, t === 'auto' ? '自動判定に戻す' : FEATURE_TYPES[t].name)));
      bulk.onchange = () => { for (const f of circles) { if (bulk.value === 'auto') { f.userSet = false; classifyCircle(f, job); } else { f.type = bulk.value; f.userSet = true; } } changed(true); };
      card.append(h('div', { class: 'part-ctl' }, bulk));
    }
    card.append(feats);
    wrap.append(card);
  }
  return wrap;
}

function featureRow(part, f) {
  const job = J();
  const types = allowedTypes(f);
  const tsel = h('select', {}, types.map(t => h('option', { value: t, selected: t === f.type }, FEATURE_TYPES[t].name)));
  tsel.onchange = () => { f.type = tsel.value; f.userSet = true; if (f.type === 'pocket' && f.depth == null && part.kind === '2d') f.depth = Math.min(1, job.stock.t / 2); changed(true); };
  const toolSel = h('select', { title: '工具' }, h('option', { value: 'auto' }, '工具: 自動'), job.tools.map(t => h('option', { value: t.id, selected: f.toolId === t.id }, `φ${t.diameter}`)));
  toolSel.onchange = () => { f.toolId = toolSel.value; changed(); };
  const opts = h('div', { class: 'opts' }, tsel);
  const isSTL = part.kind !== '2d';
  if (['outside', 'inside', 'drill'].includes(f.type)) {
    const thru = f.depth == null;
    const c = h('input', { type: 'checkbox', checked: thru });
    const d = h('input', { type: 'number', value: thru ? '' : f.depth, step: 0.1, min: 0.05, disabled: thru, placeholder: '深さ' });
    c.onchange = () => { f.depth = c.checked ? null : r2(job.stock.t / 2); changed(); };
    d.onchange = () => { const v = parseFloat(d.value); if (v > 0) { f.depth = v; changed(); } };
    opts.append(h('label', { class: 'thru' }, c, '貫通'), d);
  } else if (f.type === 'pocket') {
    if (isSTL && f.zTo != null) opts.append(h('span', { class: 'help' }, `深さ ${r2(part.height - f.zTo)} mm`));
    else {
      const d = h('input', { type: 'number', value: f.depth ?? 1, step: 0.1, min: 0.05 });
      d.onchange = () => { const v = parseFloat(d.value); if (v > 0) { f.depth = v; changed(); } };
      opts.append(d, h('span', { class: 'help' }, 'mm'));
    }
  } else if (f.type === 'engrave') {
    const d = h('input', { type: 'number', value: f.depth ?? 0.3, step: 0.05, min: 0.01 });
    d.onchange = () => { const v = parseFloat(d.value); if (v > 0) { f.depth = v; changed(); } };
    opts.append(d, h('span', { class: 'help' }, 'mm'));
  }
  if (f.type !== 'none') opts.append(toolSel);
  const hl = state.selected && state.selected.featureId === f.id;
  const row = h('div', { class: 'feat' + (hl ? ' hl' : ''), onmouseenter: () => { state.selected = { partId: part.id, inst: 0, featureId: f.id }; refreshParts(); }, onmouseleave: () => { if (state.selected && state.selected.featureId === f.id) { state.selected = { partId: part.id, inst: 0 }; refreshParts(); } } },
    h('span', { class: 'dot', style: `background:${FEATURE_TYPES[f.type].color}` }),
    h('span', { class: 'lbl', title: f.layer ? `レイヤー: ${f.layer}` : '' }, f.label || ''),
    h('span'),
    opts);
  return row;
}

function resultPanel() {
  const res = state.result;
  const job = J();
  const wrap = h('div', { class: 'sec' });
  const body = h('div', { class: 'body' });
  wrap.append(h('h3', { style: 'cursor:default' }, 'スライス結果', h('span', { class: 'badge' }, fmtDur(res.totalTime))));
  if (res.warnings.length) body.append(h('div', { class: 'note' }, h('b', {}, '注意'), h('ul', { class: 'warn-list' }, res.warnings.map(w => h('li', {}, w)))));
  else body.append(h('div', { class: 'note ok' }, '問題は見つかりませんでした'));
  const H = getHeights(job);
  body.append(h('div', { class: 'stat-grid' },
    h('span', { class: 'k' }, '素材'), h('span', {}, `${job.stock.w} × ${job.stock.h} × ${job.stock.t} mm (${materialInfo(job).name})`),
    h('span', { class: 'k' }, '推定時間'), h('span', {}, fmtDur(res.totalTime)),
    h('span', { class: 'k' }, '退避 / 安全'), h('span', {}, `上面 +${H.retract} / +${H.safe} mm`),
    h('span', { class: 'k' }, '原点'), h('span', {}, `${{ lowerleft: '左下', center: '中心', upperleft: '左上' }[job.origin.xy]} / Z ${job.origin.z === 'top' ? '素材上面' : '捨て板面'}`),
  ));
  res.toolJobs.forEach((tj, i) => {
    const vis = h('input', { type: 'checkbox', checked: state.pathVisible ? state.pathVisible[i] !== false : true });
    vis.onchange = () => { state.pathVisible = state.pathVisible || []; state.pathVisible[i] = vis.checked; viewer.setPathVisible(state.pathVisible); };
    body.append(h('div', { class: 'tj' },
      h('h4', {}, vis, `${i + 1}. ${tj.tool.name}`),
      h('div', { class: 'stat-grid' },
        h('span', { class: 'k' }, '条件'), h('span', { class: 'mono' }, `S${Math.round(tj.cut.rpm)} F${Math.round(tj.cut.feed)} Z↓${Math.round(tj.cut.plunge)} 切込${tj.cut.doc}`),
        h('span', { class: 'k' }, '時間'), h('span', {}, fmtDur(tj.stats.time)),
        h('span', { class: 'k' }, '切削距離'), h('span', {}, `${(tj.stats.feedLen / 1000).toFixed(2)} m (早送り ${(tj.stats.rapidLen / 1000).toFixed(2)} m)`),
        h('span', { class: 'k' }, '内容'), h('span', {}, summarizeOps(tj.ops)),
      )));
  });
  if (res.toolJobs.length > 1) body.append(h('div', { class: 'help' }, job.output.split === 'file' ? `工具ごとに ${res.toolJobs.length} 個のファイルを書き出します。工具交換のたびに Z 原点を合わせ直してください。` : '1ファイルに工具交換 (M0 一時停止) を入れます。'));
  body.append(h('div', { class: 'legend', style: 'margin-top:8px' },
    h('span', {}, h('i', { style: 'background:#ff5252' }), '早送り (G0)'),
    h('span', {}, h('i', { style: 'background:#ffd740' }), '下降'),
    h('span', {}, h('i', { style: 'background:linear-gradient(90deg,#5ce1f0,#3a6be0)' }), '切削 (浅→深)')));
  body.append(h('div', { style: 'margin-top:10px; display:flex; gap:6px' }, h('button', { class: 'primary alt', style: 'flex:1', onclick: exportTap }, '.tap 書き出し')));
  wrap.append(body);
  return wrap;
}

function summarizeOps(ops) {
  const c = {};
  for (const o of ops) c[o.type] = (c[o.type] || 0) + 1;
  const names = { facing: '面出し', ...Object.fromEntries(Object.entries(FEATURE_TYPES).map(([k, v]) => [k, v.name])) };
  return Object.entries(c).map(([k, n]) => `${names[k] || k}×${n}`).join('、');
}

// ---------- スライス ----------
function slice() {
  if (!P().parts.length) { toast('先に部品を読み込んでください', true); return; }
  busy(true, 'スライス中…');
  setTimeout(() => {
    try {
      const t0 = performance.now();
      const res = plan(P());
      state.result = res;
      state.dirty = false;
      state.pathVisible = res.toolJobs.map(() => true);
      viewer.setToolpath(res);
      setupSim();
      $('#btnExport').disabled = !res.toolJobs.length;
      setMode('preview');
      console.log(`slice ${Math.round(performance.now() - t0)} ms`);
      if (res.warnings.length) toast(`スライス完了 — 注意が ${res.warnings.length} 件あります`);
      else toast(`スライス完了 — 推定 ${fmtDur(res.totalTime)}`);
    } catch (err) {
      console.error(err);
      toast('スライスに失敗しました: ' + err.message, true);
    } finally {
      busy(false);
    }
  }, 30);
}

function setMode(m) {
  state.mode = m;
  $('#modePrepare').classList.toggle('active', m === 'prepare');
  $('#modePreview').classList.toggle('active', m === 'preview');
  const pv = m === 'preview' && state.result;
  $('#simbar').classList.toggle('hidden', !pv);
  $('#simInfo').classList.toggle('hidden', !pv);
  viewer.show('path', !!pv);
  viewer.show('parts', !pv);
  const cutView = !!pv && $('#simShowCut').checked && state.sim && state.sim.started;
  viewer.show('sim', cutView);
  viewer.show('stock', !cutView);
  viewer.show('tool', !!pv);
  viewer.pickEnabled = m === 'prepare';
  $('#btnArrange').classList.toggle('hidden', m !== 'prepare');
  if (!pv && state.sim) pause();
  refreshStock();
  renderRight();
}

// ---------- シミュレーション ----------
function setupSim() {
  const res = state.result;
  const job = J();
  if (state.sim && state.sim.view) state.sim.view.dispose();
  const maxD = Math.max(...res.toolJobs.map(t => t.tool.diameter), 1);
  const margin = maxD / 2 + 1.5;
  const area = (job.stock.w + 2 * margin) * (job.stock.h + 2 * margin);
  const resol = Math.max(0.08, Math.min(0.5, Math.sqrt(area / 900000)));
  const engine = new StockSim(job.stock.w, job.stock.h, job.stock.t, resol, margin);
  const timeline = [];
  let off = 0;
  for (const tj of res.toolJobs) {
    const dur = tj.moves.length ? tj.moves[tj.moves.length - 1].t : 0;
    timeline.push({ tj, start: off, end: off + dur });
    off += dur;
  }
  state.sim = { engine, view: new SimView(viewer, engine, materialInfo(job).color), timeline, total: off, t: 0, ji: 0, mi: 1, partial: 0, playing: false, pos: null, started: false };
  engine.setTool(res.toolJobs[0] ? res.toolJobs[0].tool.diameter : 3);
  $('#simSlider').value = 0;
  updateSimUI();
}

function resetSimEngine() {
  const s = state.sim;
  s.engine.reset();
  s.t = 0; s.ji = 0; s.mi = 1; s.partial = 0; s.started = false;
  if (s.timeline[0]) s.engine.setTool(s.timeline[0].tj.tool.diameter);
}

// target (分) まで進める。budget = 最大スタンプ数 (超えたら途中で止める)
function advanceTo(target, budget = Infinity) {
  const s = state.sim;
  if (!s) return;
  if (target < s.t - 1e-9) resetSimEngine();
  s.started = true;
  let used = 0;
  while (s.ji < s.timeline.length) {
    const seg = s.timeline[s.ji];
    const mv = seg.tj.moves;
    if (s.mi >= mv.length) { s.ji++; s.mi = 1; s.partial = 0; if (s.ji < s.timeline.length) s.engine.setTool(s.timeline[s.ji].tj.tool.diameter); continue; }
    const a = mv[s.mi - 1], b = mv[s.mi];
    const t0 = seg.start + (a.t || 0), t1 = seg.start + (b.t || 0);
    if (t1 <= target + 1e-12) {
      const L = Math.hypot(b.x - a.x, b.y - a.y) * (1 - s.partial);
      s.engine.segment(a, b, s.partial, 1);
      used += L / (s.engine.res * 0.5) + 1;
      s.mi++; s.partial = 0;
      s.pos = b; s.t = t1;
      if (used > budget) break;
    } else {
      const f = t1 > t0 ? (target - t0) / (t1 - t0) : 1;
      if (f > s.partial) { s.engine.segment(a, b, s.partial, f); s.partial = f; }
      s.pos = Number.isNaN(a.x) ? b : { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f };
      s.t = target;
      break;
    }
  }
  if (s.ji >= s.timeline.length) s.t = Math.min(target, s.total);
}

function updateSimUI() {
  const s = state.sim;
  if (!s) return;
  s.view.update();
  const res = state.result;
  const k = 1.12;
  $('#simTime').textContent = `${fmtMin(s.t * k)} / ${fmtMin(s.total * k)}`;
  if (!$('#simSlider').matches(':active')) $('#simSlider').value = s.total > 0 ? Math.round(s.t / s.total * 1000) : 0;
  // パスの表示範囲
  if (!s.started || s.t <= 0) viewer.setPathProgress(res.toolJobs.map(() => null));
  else viewer.setPathProgress(s.timeline.map((seg, i) => i < s.ji ? null : i > s.ji ? 0 : ((seg.tj.moves[s.mi - 1] || {})._seg || 0)));
  const done = s.ji >= s.timeline.length;
  const seg = s.timeline[Math.min(s.ji, s.timeline.length - 1)];
  if (seg) {
    const p = s.pos || { x: NaN };
    viewer.setTool(p, seg.tj.tool.diameter, $('#simShowTool').checked && s.started);
    const { oz, ox, oy } = originOf();
    const opLabel = seg.tj.ops[(seg.tj.moves[Math.min(s.mi, seg.tj.moves.length - 1)] || {}).op];
    $('#simInfo').innerHTML = `工具 ${Math.min(s.ji + 1, s.timeline.length)}/${s.timeline.length}: <b>${seg.tj.tool.name}</b><br>` +
      (s.started && !Number.isNaN(p.x) ? `X ${(p.x - ox).toFixed(2)}  Y ${(p.y - oy).toFixed(2)}  Z ${(p.z - oz).toFixed(2)}<br>` : '') +
      (done ? '✔ 加工完了' : opLabel && s.started ? `${escapeHtml(opLabel.label)}` : '▶ で削りシミュレーション');
  }
}
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function originOf() {
  const job = J();
  return { ox: job.origin.xy === 'center' ? job.stock.w / 2 : 0, oy: job.origin.xy === 'center' ? job.stock.h / 2 : job.origin.xy === 'upperleft' ? job.stock.h : 0, oz: job.origin.z === 'bottom' ? 0 : job.stock.t };
}

let rafId = 0, lastTs = 0;
function play() {
  const s = state.sim;
  if (!s) return;
  if (s.t >= s.total - 1e-9) resetSimEngine();
  s.playing = true;
  $('#simPlay').textContent = '⏸';
  if ($('#simShowCut').checked) { viewer.show('sim', true); viewer.show('stock', false); }
  lastTs = performance.now();
  const step = (ts) => {
    if (!s.playing) return;
    const dt = Math.min(0.1, (ts - lastTs) / 1000);
    lastTs = ts;
    const speed = parseFloat($('#simSpeed').value);
    const target = Math.min(s.total, s.t + dt * speed / 60);
    advanceTo(target, 60000);
    updateSimUI();
    if (s.t >= s.total - 1e-9) { pause(); return; }
    rafId = requestAnimationFrame(step);
  };
  rafId = requestAnimationFrame(step);
}
function pause() {
  if (state.sim) state.sim.playing = false;
  cancelAnimationFrame(rafId);
  $('#simPlay').textContent = '▶';
}
function togglePlay() { if (state.sim && state.sim.playing) pause(); else play(); }

function bindSim() {
  $('#simPlay').onclick = togglePlay;
  $('#simReset').onclick = () => { pause(); resetSimEngine(); updateSimUI(); viewer.show('sim', false); viewer.show('stock', true); };
  $('#simEnd').onclick = () => { pause(); busy(true, '計算中…'); setTimeout(() => { advanceTo(state.sim.total); updateSimUI(); if ($('#simShowCut').checked) { viewer.show('sim', true); viewer.show('stock', false); } busy(false); }, 20); };
  const slider = $('#simSlider');
  let pend = null;
  slider.oninput = () => {
    if (!state.sim) return;
    pause();
    const target = state.sim.total * slider.value / 1000;
    if (pend) cancelAnimationFrame(pend);
    pend = requestAnimationFrame(() => { advanceTo(target); updateSimUI(); if ($('#simShowCut').checked) { viewer.show('sim', true); viewer.show('stock', false); } });
  };
  $('#simShowCut').onchange = () => { const on = $('#simShowCut').checked && state.sim && state.sim.started; viewer.show('sim', on); viewer.show('stock', !on); };
  $('#simShowPath').onchange = () => viewer.show('path', $('#simShowPath').checked);
  $('#simShowTool').onchange = () => updateSimUI();
}

// ---------- Mac アプリ (Swift) との連携 ----------
function nativeBridge() { return window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.native; }
// Swift 側から呼ばれる
window.cncNative = {
  openFiles(list) { // [{name, base64}]
    const files = list.map(f => { const bin = atob(f.base64); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return new File([u8], f.name); });
    const proj = files.find(f => /\.(cncproj|json)$/i.test(f.name));
    if (proj) loadProject(proj); else handleFiles(files);
  },
  command(c) {
    const map = { open: '#btnOpen', save: '#btnSaveProj', openProject: '#btnLoadProj', slice: '#btnSlice', export: '#btnExport', sample: '#btnSample', shape: '#btnShape', help: '#btnHelp', arrange: '#btnArrange' };
    if (c === 'export') { exportTap(); return; }
    if (map[c]) document.querySelector(map[c]).click();
  },
  saved(msg) { toast(msg); },
};

// ---------- 書き出し ----------
async function exportTap() {
  if (state.dirty || !state.result) { slice(); return; }
  const res = state.result;
  if (!res.toolJobs.length) return;
  let base = (P().name || 'job').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'job';
  const input = prompt('ファイル名 (半角英数がおすすめ: Mach3 は日本語のパスで読めないことがあります)', base);
  if (input == null) return;
  base = input.replace(/\.tap$/i, '').trim() || base;
  const files = buildTapFiles(P(), res, base);
  if (nativeBridge()) {
    nativeBridge().postMessage({ type: 'saveTap', files: files.map(f => ({ name: f.name, text: f.text })) });
    return;
  }
  for (const f of files) {
    const blob = new Blob([f.text], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    await new Promise(r => setTimeout(r, 300));
  }
  toast(`${files.map(f => `${f.name} (${f.lines} 行)`).join(', ')} を書き出しました`);
}

// ---------- プロジェクト保存/読込 ----------
function b64(f32) {
  const u8 = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(s) {
  const bin = atob(s);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new Float32Array(u8.buffer);
}
function saveProject() {
  const data = {
    format: 'cncslicer-project', version: 1, name: P().name, job: J(),
    parts: P().parts.map(p => ({ ...p, tris: p.tris ? b64(p.tris) : undefined })),
  };
  if (nativeBridge()) { nativeBridge().postMessage({ type: 'saveProject', name: `${P().name || 'project'}.cncproj`, text: JSON.stringify(data) }); return; }
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${P().name || 'project'}.cncproj`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function loadProject(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.format !== 'cncslicer-project') throw new Error('プロジェクトファイルではありません');
    state.project = {
      name: data.name || 'job', job: deepMerge(defaultJob(), data.job || {}),
      parts: (data.parts || []).map(p => ({ ...p, tris: p.tris ? unb64(p.tris) : undefined })),
    };
    state.selected = null; state.result = null;
    changed(true);
    viewer.view('iso', J());
    toast(`${file.name} を開きました`);
  } catch (err) { toast('開けませんでした: ' + err.message, true); }
}

// ---------- ダイアログ ----------
function modal(content, onClose) {
  $('#modalBody').innerHTML = '';
  $('#modalBody').append(content);
  $('#modal').classList.remove('hidden');
  const close = () => { $('#modal').classList.add('hidden'); if (onClose) onClose(); };
  $('#modal').onclick = (e) => { if (e.target.id === 'modal') close(); };
  return close;
}

function toolsDialog() {
  const job = J();
  const tools = job.tools.map(t => ({ ...t }));
  const tbody = h('tbody');
  const draw = () => {
    tbody.innerHTML = '';
    tools.forEach((t, i) => {
      const inp = (k, w, step) => { const e = h('input', { type: k === 'name' ? 'text' : 'number', value: t[k], step: step || 'any', style: `width:${w}px` }); e.onchange = () => { t[k] = k === 'name' ? e.value : parseFloat(e.value); }; return e; };
      tbody.append(h('tr', {}, h('td', {}, inp('name', 170)), h('td', {}, inp('diameter', 60, 0.1)), h('td', {}, inp('flutes', 45, 1)), h('td', {}, inp('fluteLength', 60, 0.5)),
        h('td', {}, h('button', { class: 'small danger', disabled: tools.length <= 1, onclick: () => { tools.splice(i, 1); draw(); } }, '削除'))));
    });
  };
  draw();
  const close = modal(h('div', {},
    h('h2', {}, '工具の管理'),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, '名前'), h('th', {}, '直径 mm'), h('th', {}, '刃数'), h('th', {}, '刃長 mm'), h('th'))), tbody),
    h('p', { class: 'help' }, '加工条件は材料表から直径に合わせて自動計算されます (表にない直径は補間)。'),
    h('div', { class: 'actions' },
      h('button', { onclick: () => { tools.push({ id: uid('t'), name: '新しい工具', diameter: 1, flutes: 2, fluteLength: 4 }); draw(); } }, '+ 追加'),
      h('button', { onclick: () => close() }, 'キャンセル'),
      h('button', { class: 'primary', onclick: () => {
        for (const t of tools) { t.diameter = Math.max(0.1, t.diameter || 1); t.flutes = Math.max(1, Math.round(t.flutes || 2)); t.fluteLength = Math.max(0.5, t.fluteLength || 3); if (!t.name) t.name = `${t.diameter}mm`; }
        job.tools = tools;
        if (!tools.find(t => t.id === job.toolId)) job.toolId = tools[0].id;
        reclassifyCircles();
        close(); changed(true);
      } }, '保存'))));
}

function shapeDialog() {
  const v = { kind: 'rect', w: 80, hgt: 50, r: 3, holeD: 3.2, inset: 6, holes: true, d: 50, centerHole: 8 };
  const body = h('div');
  const draw = () => {
    body.innerHTML = '';
    const n = (label, k, unit) => { const e = h('input', { type: 'number', value: v[k], step: 0.1 }); e.onchange = () => { v[k] = parseFloat(e.value) || 0; }; return h('div', { class: 'row' }, h('label', {}, label), h('div', { class: 'ctl' }, e, h('span', { class: 'unit' }, unit || 'mm'))); };
    const c = (label, k) => { const e = h('input', { type: 'checkbox', checked: v[k] }); e.onchange = () => { v[k] = e.checked; draw(); }; return h('div', { class: 'row' }, h('label', {}, label), e); };
    body.append(h('div', { class: 'tabs2' },
      h('button', { class: v.kind === 'rect' ? 'on' : '', onclick: () => { v.kind = 'rect'; draw(); } }, '長方形の板'),
      h('button', { class: v.kind === 'circle' ? 'on' : '', onclick: () => { v.kind = 'circle'; draw(); } }, '円板')));
    if (v.kind === 'rect') {
      body.append(n('幅', 'w'), n('奥行', 'hgt'), n('角の丸み R', 'r'), c('四隅に穴', 'holes'));
      if (v.holes) body.append(n('穴径', 'holeD'), n('端からの距離', 'inset'));
    } else {
      body.append(n('直径', 'd'), n('中心穴 (0 = なし)', 'centerHole'));
    }
  };
  draw();
  const close = modal(h('div', { style: 'width:340px' }, h('h2', {}, 'かんたん図形'), body,
    h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'キャンセル'), h('button', { class: 'primary', onclick: () => {
      const closed = [];
      let name;
      if (v.kind === 'rect') {
        closed.push({ pts: roundRect(v.w, v.hgt, Math.min(v.r, v.w / 2, v.hgt / 2)), layer: '0' });
        if (v.holes && v.holeD > 0) for (const [x, y] of [[v.inset, v.inset], [v.w - v.inset, v.inset], [v.w - v.inset, v.hgt - v.inset], [v.inset, v.hgt - v.inset]]) closed.push({ pts: circleLoop(x, y, v.holeD / 2), layer: '0' });
        name = `板_${v.w}x${v.hgt}`;
      } else {
        closed.push({ pts: circleLoop(v.d / 2, v.d / 2, v.d / 2), layer: '0' });
        if (v.centerHole > 0) closed.push({ pts: circleLoop(v.d / 2, v.d / 2, v.centerHole / 2), layer: '0' });
        name = `円板_φ${v.d}`;
      }
      addPart(partFrom2D(name, { closed, open: [] }, J()));
      close(); arrange(); changed(true); viewer.view('iso', J());
    } }, '追加'))));
}

function roundRect(w, hh, r) {
  if (r <= 0.001) return [[0, 0], [w, 0], [w, hh], [0, hh]];
  const pts = [];
  const arc = (cx, cy, a0) => { for (let i = 0; i <= 12; i++) { const a = a0 + (i / 12) * Math.PI / 2; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } };
  arc(w - r, r, -Math.PI / 2); arc(w - r, hh - r, 0); arc(r, hh - r, Math.PI / 2); arc(r, r, Math.PI);
  return pts;
}

function helpDialog() {
  const close = modal(h('div', { style: 'max-width:640px' }, h('h2', {}, '使い方 (LY-2030 + Mach3)'), h('div', { html: `
  <ol>
    <li><b>読み込み</b>: DXF / SVG (2D の板もの)、STL (板もの or 3D) をドラッグ&ドロップ。<br>
      DXF のレイヤー名に <code>POCKET_1.5</code> (深さ1.5mmのポケット)、<code>ENGRAVE_0.3</code> (彫刻)、<code>IGNORE</code> (無視) と書くと自動で設定されます。</li>
    <li><b>材料・板厚・メイン工具</b> を選ぶと、回転数・送り・切込みが自動で入ります。変えたい値だけ書き換えてください (黄色表示)。</li>
    <li>右の一覧で各形状の加工を確認。外形 = 外周カット (タブ付き)、穴 = 内周カット / 突き / 位置マーク。</li>
    <li><b>スライス</b> → ▶ で削りシミュレーション。スライダーで任意の時点に移動できます。</li>
    <li><b>.tap 書き出し</b> → Mach3 の File → Load G-Code で読み込み。</li>
  </ol>
  <h3>Mach3 での原点合わせ</h3>
  <ul>
    <li>XY: 素材の<b>左下 (手前左)</b> に工具中心を合わせて Zero X / Zero Y (設定で中心・左上にも変更可)。</li>
    <li>Z: 工具の先を<b>素材の上面</b>に合わせて Zero Z (紙1枚挟むなど)。設定で捨て板面基準にもできます。</li>
    <li>工具を替えたら必ず Z を合わせ直してください (「工具ごとに別ファイル」がおすすめ)。</li>
  </ul>
  <h3>注意</h3>
  <ul>
    <li>スピンドル回転数を Mach3 で制御していない場合は、表示された S の値に手で合わせてください。</li>
    <li>起動待ちは <code>G4 P秒</code> で出力します。Mach3 の General Config で「G4 Dwell param in Milliseconds」がオンの場合は値を 1000 倍にしてください。</li>
    <li>円弧出力 (G2/G3) は Mach3 の IJ モード = Incremental (初期値) を前提にしています。</li>
    <li>クランプの高さが退避高さより高いときは「高さと原点」で退避高さを上げてください。</li>
    <li>初回は空運転 (Z を浮かせて実行) で動きを確認すると安全です。</li>
  </ul>` }), h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => close() }, '閉じる'))));
}
