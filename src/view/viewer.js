// 3D ビュー (three.js)
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { FEATURE_TYPES, instanceXf, instanceSize } from '../core/features.js';
import { pieces, normalize } from '../core/geom.js';

export class Viewer {
  constructor(el) {
    this.el = el;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setClearColor(0x1d1f22);
    el.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.5, 5000);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.15;
    this.controls.screenSpacePanning = true;
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 1.6));
    const dl = new THREE.DirectionalLight(0xffffff, 1.4); dl.position.set(-200, -300, 500); this.scene.add(dl);
    this.groups = {
      bed: new THREE.Group(), stock: new THREE.Group(), parts: new THREE.Group(), path: new THREE.Group(), sim: new THREE.Group(), tool: new THREE.Group(),
    };
    for (const g of Object.values(this.groups)) this.scene.add(g);
    this.partMeshes = [];
    this.onDrag = null; this.onSelect = null; this.onDragEnd = null;
    this._setupPicking();
    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
    const loop = () => { this.controls.update(); this.renderer.render(this.scene, this.camera); requestAnimationFrame(loop); };
    loop();
  }
  resize() {
    const w = this.el.clientWidth || 1, h = this.el.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
  clear(g) {
    const grp = this.groups[g];
    grp.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material && o.material.dispose && !o.material.shared) o.material.dispose(); });
    grp.clear();
  }

  setMachine(job) {
    this.clear('bed');
    const { x, y } = job.machine;
    const g = this.groups.bed;
    const bed = new THREE.Mesh(new THREE.PlaneGeometry(x + 20, y + 20), new THREE.MeshBasicMaterial({ color: 0x2a2d31 }));
    bed.position.set(x / 2, y / 2, -0.6);
    g.add(bed);
    const pts = [];
    for (let i = 0; i <= x; i += 10) pts.push(i, 0, -0.5, i, y, -0.5);
    for (let j = 0; j <= y; j += 10) pts.push(0, j, -0.5, x, j, -0.5);
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    g.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x3b4046 })));
    const fr = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, -0.4), new THREE.Vector3(x, 0, -0.4), new THREE.Vector3(x, y, -0.4), new THREE.Vector3(0, y, -0.4), new THREE.Vector3(0, 0, -0.4)]);
    g.add(new THREE.Line(fr, new THREE.LineBasicMaterial({ color: 0x00a58e })));
    // 原点の矢印
    const ax = (dx, dy, c) => { const a = new THREE.ArrowHelper(new THREE.Vector3(dx, dy, 0), new THREE.Vector3(0, 0, 0), 15, c, 4, 2.5); g.add(a); };
    ax(1, 0, 0xff5252); ax(0, 1, 0x69f0ae);
    this.machine = job.machine;
  }

  setStock(job, color, opacity = 0.35) {
    this.clear('stock');
    const { w, h, t } = job.stock;
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, t), new THREE.MeshStandardMaterial({ color, transparent: true, opacity, depthWrite: false, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
    m.position.set(w / 2, h / 2, t / 2);
    this.groups.stock.add(m);
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry), new THREE.LineBasicMaterial({ color: 0x9e9e9e }));
    e.position.copy(m.position);
    this.groups.stock.add(e);
    // 原点マーク (Z0)
    const oz = job.origin.z === 'bottom' ? 0 : t;
    const ox = job.origin.xy === 'center' ? w / 2 : 0, oy = job.origin.xy === 'center' ? h / 2 : job.origin.xy === 'upperleft' ? h : 0;
    const s = new THREE.Mesh(new THREE.SphereGeometry(1.2, 16, 8), new THREE.MeshBasicMaterial({ color: 0xffeb3b }));
    s.position.set(ox, oy, oz);
    this.groups.stock.add(s);
    this.stockT = t;
  }

  setParts(project, selected) {
    this.clear('parts');
    this.partMeshes = [];
    const T = project.job.stock.t;
    for (const part of project.parts) {
      part.instances.forEach((inst, ii) => {
        const grp = new THREE.Group();
        grp.position.set(inst.x, inst.y, 0);
        const xf0 = instanceXf(part, { ...inst, x: 0, y: 0 });
        const isSel = selected && selected.partId === part.id;
        if (part.tris && part.kind !== '2d') {
          const n = part.tris.length;
          const pos = new Float32Array(n);
          for (let i = 0; i < n; i += 3) { const [X, Y] = xf0(part.tris[i], part.tris[i + 1]); pos[i] = X; pos[i + 1] = Y; pos[i + 2] = part.tris[i + 2]; }
          const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
          if (((inst.rot || 0) / 90) % 2 !== 0) { /* 回転では面の向きは変わらない */ }
          geo.computeVertexNormals();
          const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: isSel ? 0x26c6da : 0x8fa3b0, roughness: 0.6, metalness: 0.1, side: THREE.DoubleSide }));
          mesh.userData = { partId: part.id, inst: ii };
          grp.add(mesh);
          this.partMeshes.push(mesh);
        } else {
          // 外形の塗り
          const outs = part.features.filter(f => f.type === 'outside' && f.geom.loop).map(f => f.geom.loop);
          const holes = part.features.filter(f => (f.type === 'inside' || f.type === 'drill') && f.geom.loop).map(f => f.geom.loop);
          const reg = normalize(outs.concat(holes));
          for (const pc of pieces(reg)) {
            const shape = new THREE.Shape(pc.outer.map(p => new THREE.Vector2(...xf0(p[0], p[1]))));
            for (const hl of pc.holes) shape.holes.push(new THREE.Path(hl.map(p => new THREE.Vector2(...xf0(p[0], p[1])))));
            const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: isSel ? 0x1e6f7a : 0x3e5563, transparent: true, opacity: 0.85, side: THREE.DoubleSide }));
            mesh.position.z = T + 0.02;
            mesh.userData = { partId: part.id, inst: ii };
            grp.add(mesh);
            this.partMeshes.push(mesh);
          }
          if (!outs.length) {
            // 外形が無い (ポケットだけ等) ときのピック用
            const sz = instanceSize(part, inst);
            const mesh = new THREE.Mesh(new THREE.PlaneGeometry(sz.w, sz.h), new THREE.MeshBasicMaterial({ color: 0x3e5563, transparent: true, opacity: 0.3 }));
            mesh.position.set(sz.w / 2, sz.h / 2, T + 0.02);
            mesh.userData = { partId: part.id, inst: ii };
            grp.add(mesh); this.partMeshes.push(mesh);
          }
        }
        // フィーチャー輪郭
        for (const f of part.features) {
          const color = new THREE.Color(FEATURE_TYPES[f.type] ? FEATURE_TYPES[f.type].color : '#999');
          const hl = selected && selected.featureId === f.id;
          const loops = [];
          if (f.geom.loop) loops.push({ pts: f.geom.loop, closed: true });
          if (f.geom.path) loops.push({ pts: f.geom.path, closed: false });
          if (f.geom.region) for (const l of f.geom.region) loops.push({ pts: l, closed: true });
          const z = f.zTo != null ? f.zTo + 0.05 : T + 0.06;
          for (const { pts, closed } of loops) {
            const arr = [];
            for (const p of pts) { const [X, Y] = xf0(p[0], p[1]); arr.push(new THREE.Vector3(X, Y, z)); }
            if (closed) arr.push(arr[0].clone());
            const geo = new THREE.BufferGeometry().setFromPoints(arr);
            const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: hl ? 0xffffff : color, transparent: f.type === 'none', opacity: f.type === 'none' ? 0.35 : 1 }));
            line.renderOrder = hl ? 3 : 2;
            grp.add(line);
          }
        }
        this.groups.parts.add(grp);
      });
    }
  }

  // ツールパス表示: mode 'type' (動作種類で色分け) / 'depth'
  setToolpath(result, opts = {}) {
    this.clear('path');
    this.pathObjs = [];
    if (!result) return;
    const top = result.T;
    result.toolJobs.forEach((tj, ji) => {
      const mv = tj.moves;
      const pos = new Float32Array(mv.length * 6), col = new Float32Array(mv.length * 6);
      const cR = new THREE.Color(0xff5252), cP = new THREE.Color(0xffd740), c = new THREE.Color();
      let n = 0;
      for (let i = 1; i < mv.length; i++) {
        const a = mv[i - 1], b = mv[i];
        if (Number.isNaN(a.x) || Number.isNaN(b.x)) continue;
        pos.set([a.x, a.y, a.z, b.x, b.y, b.z], n * 6);
        let cc;
        if (b.g === 0) cc = cR;
        else if (Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6) cc = cP;
        else {
          const t = Math.max(0, Math.min(1, (top - Math.min(a.z, b.z)) / Math.max(0.1, top + 0.3)));
          c.setHSL(0.52 + 0.17 * t, 0.85, 0.62 - 0.18 * t); cc = c;
        }
        col.set([cc.r, cc.g, cc.b, cc.r, cc.g, cc.b], n * 6);
        n++;
        b._seg = n; // この動作までの線分数
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, n * 6), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col.subarray(0, n * 6), 3));
      const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.95 });
      const ls = new THREE.LineSegments(geo, mat);
      ls.visible = opts.visible ? opts.visible[ji] !== false : true;
      ls.userData.total = n;
      this.groups.path.add(ls);
      this.pathObjs.push(ls);
    });
  }
  // 各工具ジョブのパスを途中まで表示 (segs = 表示する線分数; null = 全部)
  setPathProgress(list) {
    if (!this.pathObjs) return;
    this.pathObjs.forEach((ls, i) => {
      const s = list[i];
      ls.geometry.setDrawRange(0, s == null ? Infinity : s * 2);
    });
  }
  setPathVisible(flags) { (this.pathObjs || []).forEach((ls, i) => { ls.visible = flags[i] !== false; }); }

  setTool(pos, diameter, visible = true) {
    const g = this.groups.tool;
    if (!this.toolMesh || this.toolDia !== diameter) {
      this.clear('tool');
      const len = 25;
      const cut = new THREE.Mesh(new THREE.CylinderGeometry(diameter / 2, diameter / 2, 12, 24), new THREE.MeshStandardMaterial({ color: 0xffca28, metalness: 0.6, roughness: 0.3 }));
      cut.rotation.x = Math.PI / 2; cut.position.z = 6;
      const shank = new THREE.Mesh(new THREE.CylinderGeometry(Math.max(diameter / 2, 1.75), Math.max(diameter / 2, 1.75), len, 24), new THREE.MeshStandardMaterial({ color: 0xb0bec5, metalness: 0.7, roughness: 0.3 }));
      shank.rotation.x = Math.PI / 2; shank.position.z = 12 + len / 2;
      const grp = new THREE.Group(); grp.add(cut); grp.add(shank);
      g.add(grp);
      this.toolMesh = grp; this.toolDia = diameter;
    }
    this.toolMesh.visible = visible && pos && !Number.isNaN(pos.x);
    if (this.toolMesh.visible) this.toolMesh.position.set(pos.x, pos.y, pos.z);
  }
  hideTool() { if (this.toolMesh) this.toolMesh.visible = false; }

  show(groupName, v) { this.groups[groupName].visible = v; }

  view(kind, job) {
    const w = job.stock.w, h = job.stock.h, t = job.stock.t;
    const c = new THREE.Vector3(w / 2, h / 2, t / 2);
    const R = Math.max(w, h, 40) * 1.25;
    if (kind === 'top') this.camera.position.set(c.x, c.y + 0.001, c.z + R * 1.6);
    else if (kind === 'front') this.camera.position.set(c.x, c.y - R * 1.5, c.z + R * 0.25);
    else this.camera.position.set(c.x - R * 0.6, c.y - R * 1.1, c.z + R * 0.95);
    this.controls.target.copy(c);
    this.camera.updateProjectionMatrix();
  }

  _setupPicking() {
    const dom = this.renderer.domElement;
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let drag = null;
    const setNdc = (e) => { const r = dom.getBoundingClientRect(); ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); };
    const planeHit = (z) => { const p = new THREE.Vector3(); ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), p); return p; };
    dom.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.pickEnabled) return;
      setNdc(e); ray.setFromCamera(ndc, this.camera);
      const hits = ray.intersectObjects(this.partMeshes, false);
      if (!hits.length) { if (this.onSelect) this.onSelect(null); return; }
      const ud = hits[0].object.userData;
      const grp = hits[0].object.parent;
      const z = this.stockT || 0;
      const p = planeHit(z);
      drag = { ud, grp, start: p.clone(), orig: grp.position.clone(), moved: false };
      this.controls.enabled = false;
      dom.setPointerCapture(e.pointerId);
      if (this.onSelect) this.onSelect(ud);
    });
    dom.addEventListener('pointermove', (e) => {
      if (!drag) return;
      setNdc(e); ray.setFromCamera(ndc, this.camera);
      const p = planeHit(this.stockT || 0);
      let nx = drag.orig.x + p.x - drag.start.x, ny = drag.orig.y + p.y - drag.start.y;
      nx = Math.round(nx * 2) / 2; ny = Math.round(ny * 2) / 2;
      drag.grp.position.set(nx, ny, 0);
      drag.moved = true;
      if (this.onDrag) this.onDrag(drag.ud, nx, ny);
    });
    const end = (e) => {
      if (!drag) return;
      this.controls.enabled = true;
      try { dom.releasePointerCapture(e.pointerId); } catch (_) { /* noop */ }
      if (drag.moved && this.onDragEnd) this.onDragEnd(drag.ud, drag.grp.position.x, drag.grp.position.y);
      drag = null;
    };
    dom.addEventListener('pointerup', end);
    dom.addEventListener('pointercancel', end);
  }
}

// ---- 削りシミュレーションの表示 (ハイトマップをテクスチャにして頂点シェーダで変位) ----
export class SimView {
  constructor(viewer, sim, color) {
    this.viewer = viewer;
    this.sim = sim;
    viewer.clear('sim');
    const { nx, ny, res, x0, y0 } = sim;
    this.tex = new THREE.DataTexture(sim.hm, nx, ny, THREE.RedFormat, THREE.FloatType);
    this.tex.minFilter = THREE.NearestFilter; this.tex.magFilter = THREE.NearestFilter;
    this.tex.needsUpdate = true;
    const W = (nx - 1) * res, H = (ny - 1) * res;
    const geo = new THREE.PlaneGeometry(W, H, nx - 1, ny - 1);
    const uniforms = {
      hmap: { value: this.tex }, texel: { value: new THREE.Vector2(1 / nx, 1 / ny) }, n: { value: new THREE.Vector2(nx, ny) },
      res: { value: res }, matColor: { value: new THREE.Color(color) }, spoil: { value: new THREE.Color(0x6d5a43) }, T: { value: sim.t },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: `
        uniform sampler2D hmap; uniform vec2 n;
        varying vec2 vTc; varying float vH;
        void main() {
          vec2 tc = (uv * (n - 1.0) + 0.5) / n;
          float h = texture2D(hmap, tc).r;
          vTc = tc; vH = h;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position.xy, h, 1.0);
        }`,
      fragmentShader: `
        uniform sampler2D hmap; uniform vec2 texel; uniform float res; uniform vec3 matColor; uniform vec3 spoil; uniform float T;
        varying vec2 vTc; varying float vH;
        void main() {
          float hl = texture2D(hmap, vTc - vec2(texel.x, 0.0)).r;
          float hr = texture2D(hmap, vTc + vec2(texel.x, 0.0)).r;
          float hd = texture2D(hmap, vTc - vec2(0.0, texel.y)).r;
          float hu = texture2D(hmap, vTc + vec2(0.0, texel.y)).r;
          vec3 nrm = normalize(vec3(-(hr - hl) / (2.0 * res), -(hu - hd) / (2.0 * res), 1.0));
          float l1 = max(dot(nrm, normalize(vec3(-0.4, -0.6, 0.8))), 0.0);
          float l2 = max(dot(nrm, normalize(vec3(0.6, 0.3, 0.5))), 0.0);
          float shade = 0.35 + 0.55 * l1 + 0.25 * l2;
          vec3 base = vH <= 0.001 ? spoil : mix(matColor, matColor * 0.55, clamp((T - vH) / max(T, 0.1), 0.0, 1.0));
          if (vH > 0.001 && vH < T - 0.001) base = mix(base, vec3(0.95, 0.75, 0.35), 0.18);
          gl_FragColor = vec4(base * shade, 1.0);
        }`,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x0 + W / 2, y0 + H / 2, 0);
    mesh.frustumCulled = false;
    viewer.groups.sim.add(mesh);
    this.mesh = mesh;
  }
  update() { this.tex.needsUpdate = true; }
  dispose() { this.viewer.clear('sim'); this.tex.dispose(); }
}
