// 3MF 読み込み (ZIP + XML)。外部ライブラリなし。
// 対応: 単位 (unit)、build item / component の変換行列、Production 拡張の p:path (Orca / Bambu のプロジェクト形式)
// 戻り値: [{ name, tris: Float32Array }]  (build item ごと)

const UNITS = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };

export async function parse3MF(buffer) {
  const zip = readZip(new Uint8Array(buffer));
  const text = async (name) => {
    const e = zip.get(normPath(name));
    if (!e) return null;
    return new TextDecoder().decode(await inflate(e));
  };
  // メインのモデルファイル (_rels/.rels の 3dmodel リレーション、なければ 3D/3dmodel.model)
  let main = '3D/3dmodel.model';
  const rels = await text('_rels/.rels');
  if (rels) {
    const m = /<Relationship\b[^>]*Type="[^"]*3dmodel"[^>]*>/i.exec(rels) || /<Relationship\b[^>]*Target="([^"]+\.model)"[^>]*>/i.exec(rels);
    const t = m && /Target="([^"]+)"/i.exec(m[0]);
    if (t) main = t[1];
  }
  if (!zip.has(normPath(main))) {
    const any = [...zip.keys()].find(k => /\.model$/i.test(k));
    if (!any) throw new Error('3MF の中にモデルが見つかりません');
    main = any;
  }
  const models = new Map(); // path -> parsed model
  const load = async (path) => {
    const p = normPath(path);
    if (models.has(p)) return models.get(p);
    const xml = await text(p);
    if (xml == null) throw new Error(`3MF: ${p} が見つかりません`);
    const m = parseModelXML(xml);
    models.set(p, m);
    return m;
  };
  const root = await load(main);
  const scale = UNITS[root.unit] || 1;

  // object の三角形を変換行列付きで書き出す
  const emit = async (model, modelPath, objectId, M, out, depth) => {
    const obj = model.objects.get(objectId);
    if (!obj || depth > 16) return;
    if (obj.vertices) {
      const v = obj.vertices, t = obj.triangles;
      for (let i = 0; i < t.length; i++) {
        const a = t[i];
        for (const vi of a) {
          const x = v[vi * 3], y = v[vi * 3 + 1], z = v[vi * 3 + 2];
          out.push(
            (x * M[0] + y * M[3] + z * M[6] + M[9]) * scale,
            (x * M[1] + y * M[4] + z * M[7] + M[10]) * scale,
            (x * M[2] + y * M[5] + z * M[8] + M[11]) * scale);
        }
      }
    }
    for (const c of obj.components || []) {
      const childPath = c.path ? c.path : modelPath;
      const childModel = c.path ? await load(c.path) : model;
      await emit(childModel, childPath, c.objectid, mul(c.transform, M), out, depth + 1);
    }
  };

  const parts = [];
  const items = root.items.length ? root.items : [...root.objects.keys()].map(id => ({ objectid: id, transform: IDENT }));
  for (const it of items) {
    const out = [];
    const itemModel = it.path ? await load(it.path) : root;
    await emit(itemModel, it.path || main, it.objectid, it.transform, out, 0);
    if (out.length >= 9) {
      const obj = itemModel.objects.get(it.objectid);
      parts.push({ name: (obj && obj.name) || `object_${it.objectid}`, tris: new Float32Array(out) });
    }
  }
  if (!parts.length) throw new Error('3MF に三角形メッシュがありません');
  return parts;
}

const IDENT = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
// 3MF の行列は行ベクトル [x y z 1] × M。A を先に、B を後に適用 → A×B
function mul(A, B) {
  const r = new Array(12);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
  for (let j = 0; j < 3; j++) r[9 + j] = A[9] * B[j] + A[10] * B[3 + j] + A[11] * B[6 + j] + B[9 + j];
  return r;
}
function parseTransform(s) {
  if (!s) return IDENT;
  const v = s.trim().split(/\s+/).map(Number);
  return v.length === 12 && v.every(Number.isFinite) ? v : IDENT;
}
function attr(tag, name) {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`).exec(tag);
  return m ? m[1] : null;
}
function normPath(p) { return p.replace(/^\/+/, ''); }

// 正規表現で読む (DOMParser の無い Node でもテストできるように)
export function parseModelXML(xml) {
  const unitM = /<model\b[^>]*>/i.exec(xml);
  const unit = (unitM && attr(unitM[0], 'unit')) || 'millimeter';
  const objects = new Map();
  const objRe = /<object\b([^>]*?)(\/>|>([\s\S]*?)<\/object>)/g;
  let m;
  while ((m = objRe.exec(xml))) {
    const head = m[1], body = m[3] || '';
    const id = attr(head, 'id');
    const obj = { name: attr(head, 'name') };
    const vsec = /<vertices\b[^>]*>([\s\S]*?)<\/vertices>/.exec(body);
    if (vsec) {
      const vs = [];
      const vre = /<vertex\b([^>]*)\/?>/g;
      let v;
      while ((v = vre.exec(vsec[1]))) vs.push(+attr(v[1], 'x'), +attr(v[1], 'y'), +attr(v[1], 'z'));
      const ts = [];
      const tsec = /<triangles\b[^>]*>([\s\S]*?)<\/triangles>/.exec(body);
      if (tsec) {
        const tre = /<triangle\b([^>]*)\/?>/g;
        let t;
        while ((t = tre.exec(tsec[1]))) ts.push([+attr(t[1], 'v1'), +attr(t[1], 'v2'), +attr(t[1], 'v3')]);
      }
      obj.vertices = new Float64Array(vs);
      obj.triangles = ts;
    }
    const csec = /<components\b[^>]*>([\s\S]*?)<\/components>/.exec(body);
    if (csec) {
      obj.components = [];
      const cre = /<component\b([^>]*)\/?>/g;
      let c;
      while ((c = cre.exec(csec[1]))) obj.components.push({ objectid: attr(c[1], 'objectid'), transform: parseTransform(attr(c[1], 'transform')), path: attr(c[1], 'p:path') });
    }
    objects.set(id, obj);
  }
  const items = [];
  const bsec = /<build\b[^>]*>([\s\S]*?)<\/build>/.exec(xml);
  if (bsec) {
    const ire = /<item\b([^>]*)\/?>/g;
    let it;
    while ((it = ire.exec(bsec[1]))) items.push({ objectid: attr(it[1], 'objectid'), transform: parseTransform(attr(it[1], 'transform')), path: attr(it[1], 'p:path') });
  }
  return { unit, objects, items };
}

// ---- 最小限の ZIP リーダー (中央ディレクトリを読む) ----
function readZip(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const u64 = (o) => dv.getUint32(o, true) + dv.getUint32(o + 4, true) * 2 ** 32;
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('3MF (ZIP) として読めませんでした');
  let count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  // ZIP64 (Fusion などが出力): EOCD64 ロケーター → EOCD64
  const loc = eocd - 20;
  if (loc >= 0 && dv.getUint32(loc, true) === 0x07064b50) {
    const e64 = u64(loc + 8);
    if (dv.getUint32(e64, true) === 0x06064b50) { count = u64(e64 + 32); p = u64(e64 + 48); }
  }
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    let csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    let local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
    // ZIP64 拡張フィールド (0xFFFFFFFF の値だけが順に入っている)
    let x = p + 46 + nlen;
    const xend = x + elen;
    while (x + 4 <= xend) {
      const id = dv.getUint16(x, true), sz = dv.getUint16(x + 2, true);
      if (id === 0x0001) {
        let q = x + 4;
        if (usize === 0xffffffff) { usize = u64(q); q += 8; }
        if (csize === 0xffffffff) { csize = u64(q); q += 8; }
        if (local === 0xffffffff) { local = u64(q); q += 8; }
      }
      x += 4 + sz;
    }
    const lnlen = dv.getUint16(local + 26, true), lelen = dv.getUint16(local + 28, true);
    const start = local + 30 + lnlen + lelen;
    entries.set(normPath(name), { method, data: u8.subarray(start, start + csize) });
    p += 46 + nlen + elen + clen;
  }
  return entries;
}

async function inflate(e) {
  if (e.method === 0) return e.data;
  if (e.method !== 8) throw new Error('3MF: 対応していない圧縮形式です');
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([e.data]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
