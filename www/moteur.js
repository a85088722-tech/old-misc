/* Casario — moteur maison : carte, itinéraire et adresses.
   Tout tourne dans le téléphone à partir des fichiers du dossier data/ (données © contributeurs OpenStreetMap, ODbL).
   Aucun service externe n'est appelé. */
(function () {
'use strict';
const WORLD = 2 ** 26, TS = 8192, DATA = 'data/';
const MPU = 40075016.686 * Math.cos(50.43 * Math.PI / 180) / WORLD; // mètres par unité
const norm = s => s.toLowerCase().replace(/œ/g, 'oe').replace(/æ/g, 'ae').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const lon2u = lon => (lon + 180) / 360 * WORLD;
const lat2v = lat => { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * WORLD; };
const u2lon = u => u / WORLD * 360 - 180;
const v2lat = v => { const n = Math.PI - 2 * Math.PI * v / WORLD; return Math.atan(Math.sinh(n)) * 180 / Math.PI; };

async function gunzip(buf) {
  const u = new Uint8Array(buf);
  if (u[0] !== 0x1f || u[1] !== 0x8b) return buf;
  if (typeof DecompressionStream === 'undefined') throw new Error('Navigateur trop ancien (DecompressionStream)');
  return await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
async function getBuf(path, opt) {
  // binaire d'abord (hébergement normal), sinon la copie base64 (aperçu)
  try { const r = await fetch(DATA + path, opt); const ct = r.headers.get('content-type') || ''; if (r.ok && !ct.includes('text/html')) return await r.arrayBuffer(); } catch (e) {}
  const r = await fetch(DATA + path + '.b64.txt', opt);
  if (!r.ok) throw new Error('Fichier introuvable : ' + path);
  const t = (await r.text()).trim();
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(t).buffer;
  const bin = atob(t), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u.buffer;
}

/* ---------------- données de carte ---------------- */
let META = null, metaP = null;
const packs = {}, packUse = [];
function loadMeta() { return metaP || (metaP = fetch(DATA + 'meta.json', { cache: 'no-cache' }).then(r => r.json()).then(m => { META = m; initRegions(m); return m; }).catch(e => { metaP = null; throw e; })); }
function pack(name) { // garde en mémoire les derniers paquets ouverts seulement (la Belgique entière ne tient pas en mémoire)
  const i = packUse.indexOf(name); if (i >= 0) packUse.splice(i, 1); packUse.push(name);
  while (packUse.length > 10) delete packs[packUse.shift()];
  return packs[name] || (packs[name] = getBuf(name).catch(e => { delete packs[name]; throw e; }));
}

/* ---------------- régions (provinces) : la carte est découpée, on télécharge sa zone d'abord ---------------- */
const REG = { list: [], byId: {}, packReg: {}, home: [], homePcs: [] };
function initRegions(m) {
  REG.list = m.regions || []; REG.byId = {}; REG.packReg = {};
  for (const r of REG.list) { REG.byId[r.id] = r; for (const f of r.files) REG.packReg[f] = r.id; }
  computeHome();
}
function computeHome() { const r = regionsOfPcs(REG.homePcs); REG.home = r.length ? r : [(META && META.home) || (REG.list[0] && REG.list[0].id)].filter(Boolean); }
function regionOfPc(pc) { // code postal belge → province
  const s = String(pc || '').trim(); if (!/^\d{4}$/.test(s)) return null; const n = +s;
  for (const r of REG.list) for (const [a, b] of r.pc || []) if (n >= a && n <= b) return r.id;
  return null;
}
function regionAt(u, v) { if (!META) return null; const i = META.tiles[Math.floor(u / TS) + '_' + Math.floor(v / TS)]; return i ? REG.packReg[i[0]] || null : null; }
function inMap(lat, lon) { // dans la carte = sur une tuile qui existe (ou près d'une)
  if (!META) { const b = [2.5, 49.45, 6.45, 51.55]; return lon > b[0] && lon < b[2] && lat > b[1] && lat < b[3]; }
  const u = lon2u(lon), v = lat2v(lat); for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (regionAt(u + dx * TS, v + dy * TS)) return true; return false;
}
function setHome(pcs) { // codes postaux de « Ma zone » (et du dépôt) → provinces chargées et téléchargées en premier
  REG.homePcs = [...new Set((pcs || []).filter(Boolean))]; if (META) computeHome();
  return REG.home;
}
function regionsOfPcs(pcs) { return [...new Set((pcs || []).map(regionOfPc).filter(Boolean))]; }
const POLY = new Set([0, 1, 2, 3, 4, 5]);
const ROADS = [20, 21, 22, 23, 24, 25, 26, 27, 28];

function decodeTile(buf) { const g = decodeTileG(buf); let r; do r = g.next(); while (!r.done); return r.value; }
function* decodeTileG(buf) { // décodage couche par couche : peut être étalé sur plusieurs images
  const u = new Uint8Array(buf); let p = 4;
  const uv = () => { let r = 0, s = 1, b; do { b = u[p++]; r += (b & 127) * s; s *= 128; } while (b & 128); return r; };
  const sv = () => { const v = uv(); return v % 2 ? -(v + 1) / 2 : v / 2; };
  const ox = uv(), oy = uv(), nl = uv();
  const names = JSON.parse(new TextDecoder().decode(u.subarray(p, p + nl))); p += nl;
  const paths = {}, labels = [], nL = uv();
  for (let l = 0; l < nL; l++) {
    const id = uv(), n = uv(), closed = POLY.has(id), road = id >= 20, chunks = [];
    let path = new Path2D(); chunks.push(path);
    let cx = 0, cy = 0;
    for (let f = 0; f < n; f++) {
      if (closed && f && f % 400 === 0) { path = new Path2D(); chunks.push(path); yield; } // paquets de 400 formes : bien plus rapide qu'une forme géante
      const ni = uv(), nr = uv(); let best = null;
      for (let r = 0; r < nr; r++) {
        const np = uv(); let px = 0, py = 0, rx = 0, ry = 0, ra = null, rl = 0;
        const close = () => { if (ra != null && rl > 0 && (!best || rl > best.l)) { const a = Math.atan2(py - ry, px - rx); best = { l: Math.hypot(px - rx, py - ry), x: (px + rx) / 2, y: (py + ry) / 2, a }; } };
        for (let k = 0; k < np; k++) {
          cx += sv(); cy += sv();
          if (k === 0) { path.moveTo(cx, cy); rx = cx; ry = cy; } else {
            path.lineTo(cx, cy);
            if (road && ni) { // suites de segments presque droites, pour poser le nom de rue
              const a = Math.atan2(cy - py, cx - px);
              if (ra == null) { ra = a; rl = 0; }
              else { let d = a - ra; d = Math.atan2(Math.sin(d), Math.cos(d)); if (Math.abs(d) > .3) { close(); rx = px; ry = py; ra = a; rl = 0; } }
              rl += Math.hypot(cx - px, cy - py);
            }
          }
          px = cx; py = cy;
        }
        if (road && ni) close();
        if (closed) path.closePath();
      }
      if (best && best.l > 40) labels.push({ t: names[ni - 1], x: ox + best.x, y: oy + best.y, a: best.a, l: best.l, c: id });
    }
    paths[id] = chunks.length === 1 ? chunks[0] : chunks;
    yield;
  }
  // un seul libellé par nom et par tuile (le plus long)
  const byName = {};
  for (const lb of labels) if (!byName[lb.t] || byName[lb.t].l < lb.l) byName[lb.t] = lb;
  return { ox, oy, paths, labels: Object.values(byName).sort((a, b) => a.c - b.c || b.l - a.l) };
}

/* ---------------- styles ---------------- */
const STY = {
  nuit: { bg: '#14171c', 3: '#181c22', 4: '#1b1d24', 2: '#16241c', 1: '#132019', 0: '#12314b', 10: '#1d4a6c', 11: '#1a3d58', bld: '#1f242c', bldS: '#2a313b', rail: '#3b4049',
    road: { 20: ['#7d4526', '#2a1509'], 21: ['#6b4129', '#26150c'], 22: ['#5c4637', '#221a15'], 23: ['#504d4a', '#202226'], 24: ['#4b4f56', '#202328'], 25: ['#363b43', '#1b1e23'], 26: ['#2b3037', '#1b1e23'], 27: ['#3a392f', null], 28: ['#2e333a', null] },
    txt: '#a1a9b4', halo: '#111418', place: '#d4d8de', route: '#1a84ff', routeC: '#06213f', done: '#59606a' },
  jour: { bg: '#f2f0ea', 3: '#ebe8e1', 4: '#e5e1da', 2: '#d5eacd', 1: '#cbe2c1', 0: '#a8d3ef', 10: '#8cc5ea', 11: '#a8d3ef', bld: '#e2ded6', bldS: '#cfc9bf', rail: '#bab4ab',
    road: { 20: ['#ff9b63', '#d75f27'], 21: ['#ffb07c', '#dc7a44'], 22: ['#ffd3b2', '#e2a27a'], 23: ['#fff3e3', '#d9c4aa'], 24: ['#ffffff', '#d3cdc3'], 25: ['#ffffff', '#d7d1c7'], 26: ['#ffffff', '#ddd8cf'], 27: ['#e6dfcf', null], 28: ['#e3ded5', null] },
    txt: '#4e5661', halo: '#ffffff', place: '#262b31', route: '#1a84ff', routeC: '#0c4f9e', done: '#a3a9b1' }
};
/* GPS « Couleur » : carte claire et douce, itinéraire bleu-violet ; et sa version de nuit */
STY.couleur = { ...STY.jour, bg: '#eef0f3', 3: '#e8ebef', 4: '#e4e7ec', 2: '#d8eadc', 1: '#cfe4d4', 0: '#c4d9f2', 10: '#b2cdee', 11: '#c4d9f2', bld: '#e1e4ea', bldS: '#c3c9d3', bldR: '#f4f5f8', rail: '#b5bcc8',
  road: { 20: ['#d7dfee', '#9aa8c2'], 21: ['#e2e8f2', '#adb8cc'], 22: ['#ffffff', '#c6cdd9'], 23: ['#ffffff', '#ccd2dd'], 24: ['#ffffff', '#d3d8e1'], 25: ['#ffffff', '#d7dce4'], 26: ['#ffffff', '#dcdfe6'], 27: ['#e6e9ee', null], 28: ['#e3e6eb', null] },
  txt: '#4a5a72', place: '#0b1b33', route: '#1f5eff', routeC: '#0b3bb3', done: '#b5bcc8' };
STY.couleurN = { ...STY.nuit, bg: '#0e1626', bld: '#172235', bldS: '#22304a', bldR: '#1e2d47', route: '#3d7bff', routeC: '#0b2a6e', done: '#4a5a72' };
STY.sat = { bg: '#1c2024', bld: '#0000', bldS: '#0000', rail: '#ffffff55', 10: '#0000', 11: '#0000',
  road: { 20: ['#f7c35fdd', null], 21: ['#f7d27fcc', null], 22: ['#ffffffcc', null], 23: ['#ffffffb8', null], 24: ['#ffffffa8', null], 25: ['#ffffff90', null], 26: ['#ffffff70', null], 27: ['#ffffff50', null], 28: ['#ffffff45', null] },
  txt: '#ffffff', halo: '#000000b0', place: '#ffffff', route: '#1a84ff', routeC: '#0a3d7a', done: '#c9cdd3' };
/* photos aériennes officielles (en ligne) : SPW Wallonie et Digitaal Vlaanderen (Flandre + Bruxelles) */
const FLAM = new Set(['bruxelles', 'brabant-flamand', 'anvers', 'limbourg', 'flandre-orientale', 'flandre-occidentale']);
const SAT_O = 20037508.342789244;
function satUrl(src, z, x, y, png) {
  if (src === 'vl') return `https://geo.api.vlaanderen.be/OMWRGBMRVL/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=omwrgbmrvl&STYLE=&FORMAT=image/png&TILEMATRIXSET=GoogleMapsVL&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}`;
  const m = 2 * SAT_O / 2 ** z, x0 = -SAT_O + x * m, y1 = SAT_O - y * m;
  return `https://geoservices.wallonie.be/arcgis/rest/services/IMAGERIE/ORTHO_LAST/MapServer/export?bbox=${x0.toFixed(2)},${(y1 - m).toFixed(2)},${(x0 + m).toFixed(2)},${y1.toFixed(2)}&bboxSR=3857&imageSR=3857&size=256,256&format=${png ? 'png32&transparent=true' : 'jpg'}&f=image`;
}
const RW = { 20: 13, 21: 12, 22: 11, 23: 10, 24: 9, 25: 7, 26: 4, 27: 2.5, 28: 1.6 };
const RMIN = { 20: 1.7, 21: 1.4, 22: 1.2, 23: 1, 24: .8, 25: .6, 26: .5, 27: .6, 28: .6 };
const RZ = { 20: 0, 21: 0, 22: 0, 23: 9.5, 24: 10.5, 25: 12.5, 26: 14.3, 27: 14.3, 28: 15.3 };
const PLACE_Z = [7, 9.5, 11, 11.3, 13, 13.8, 14.2];
const PLACE_F = [17, 15, 13.5, 13, 12, 11.5, 11];

const z0ok = z => z >= 8;
/* ---------------- la carte ---------------- */
class Carte {
  static OID = 0;
  constructor(canvas) {
    this.cv = canvas; this.ctx = canvas.getContext('2d');
    this.cx = lon2u(4.444); this.cy = lat2v(50.411); this.z = 13; this.rot = 0;
    this.anchor = [0.5, 0.5]; this.style = 'nuit';
    this.tiles = new Map(); this.btiles = new Map(); this.overview = null; this.sat = false; this.imgs = new Map();
    this.route = null; this.pins = []; this.me = null; this.onPin = null; this.onMove = null;
    this.dirty = true; this.anim = null; this.tw = {}; this.ptr = new Map(); this.lastTap = 0;
    this._resize(); addEventListener('resize', () => this._resize());
    if (window.ResizeObserver) new ResizeObserver(() => this._resize()).observe(canvas);
    this._gestures();
    loadMeta().then(() => this.invalidate()).catch(e => (this.err = e.message));
    getBuf('overview.bin').then(gunzip).then(b => { this.overview = decodeTile(b); this.invalidate(); }).catch(e => (this.err = e.message));
    if (document.fonts) document.fonts.ready.then(() => { this.tw = {}; this.invalidate(); });
    this.dAvg = 0; this.lastDraw = 0;
    const loop = t => { // si un dessin prend plus de 12 ms, on passe à 30 images/s pour éviter les saccades
      if (this.anim) this._step(t);
      if (this._dq && this._dq.length) { // décodage des morceaux de carte étalé : 6 ms par image au plus
        const a = performance.now(); let n = 0;
        let fin = 0;
        while (this._dq.length && (n === 0 || performance.now() - a < 6)) {
          const it = this._dq[0], [st, k, g] = it; n++;
          if (!st.has(k)) { this._dq.shift(); continue; }
          try { const r = g.next(); if (r.done) { this._dq.shift(); st.set(k, r.value); fin++; } } catch (e) { this._dq.shift(); st.delete(k); }
        }
        if (fin) this._sig = null; this.dirty = true;
      }
      if (this.dirty && !(this.dAvg > 12 && t - this.lastDraw < 31)) { this.dirty = false; const a = performance.now(); this.draw(); const d = performance.now() - a; if (d > 0.5) this.dAvg = this.dAvg * .85 + d * .15; this.lastDraw = t; }
      requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }
  redraw() { this.dirty = true; } // redessine seulement si quelque chose a changé à l'écran
  invalidate() { this._sig = null; this.dirty = true; } // contenu nouveau (tuiles, polices) : redessin obligatoire
  _oid(o) { return o ? (o.__oid || (o.__oid = ++Carte.OID)) : 0; }
  _signature() { // tout ce qui change l'image : si rien n'a bougé, on garde l'image précédente (fluidité)
    const r = this.route, me = this.me, cams = typeof this.cams === 'function' ? this.cams() : this.cams;
    let ps = ''; for (const p of this.pins || []) ps += (p.id ?? '') + (p.fill || '') + (p.txt || '') + (p.cur ? 1 : 0) + Math.round(p.u) + ',' + Math.round(p.v) + ';';
    return [this.cx.toFixed(2), this.cy.toFixed(2), this.z.toFixed(3), this.rot.toFixed(4), this.W, this.H, this.dpr, this.style, this.sat ? 1 : 0, this.anchor[0], this.anchor[1], this.T ? 1 : 0,
      this._oid(this.nums), this._oid(r), r ? [(r.active || []).length, (r.todo || []).length, (r.done || []).length].join('.') : '', this._oid(this.traffic), (this.traffic || []).length,
      me ? [this.tiltK || 0, Math.round(me.u), Math.round(me.v), Math.round(me.h || 0), me.nav ? 1 : 0, Math.round(me.acc || 0)].join('.') : '', cams ? cams.length : 0, ps].join('|');
  }
  _resize() {
    const r = this.cv.getBoundingClientRect(), d = Math.min(this.dprMax || 3, devicePixelRatio || 1);
    this.W = this.cv.clientWidth || r.width || 360; this.H = this.cv.clientHeight || r.height || 640; this.dpr = d;
    this.cv.width = Math.round(this.W * d); this.cv.height = Math.round(this.H * d);
    this._sig = null; this.dirty = true; // changer la taille du canvas l'efface : redessin obligatoire
    // carte inclinée (vue 3D) : les épingles sont dessinées debout sur un calque au-dessus, pas couchées sur la carte
    const tf = getComputedStyle(this.cv).transform; this.T = null;
    if (tf && tf !== 'none' && window.DOMMatrix) {
      const host = this.cv.parentElement;
      if (!this.ovc) { const c = document.createElement('canvas'); c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:0'; this.cv.after(c); this.ovc = c; this.octx = c.getContext('2d'); }
      const OW = host.clientWidth, OH = host.clientHeight; this.ovc.width = Math.round(OW * d); this.ovc.height = Math.round(OH * d); this.ovc.style.display = '';
      this.T = { m: new DOMMatrix(tf), L: this.cv.offsetLeft, Tp: this.cv.offsetTop, ox: this.W / 2, oy: this.H, OW, OH };
    } else if (this.ovc) { this.ovc.style.display = 'none'; }
    this.redraw();
  }
  get s() { return 256 * 2 ** this.z / WORLD; }
  toScreen(u, v) {
    const s = this.s, dx = (u - this.cx) * s, dy = (v - this.cy) * s, c = Math.cos(this.rot), n = Math.sin(this.rot);
    return [this.W * this.anchor[0] + c * dx - n * dy, this.H * this.anchor[1] + n * dx + c * dy];
  }
  toWorld(x, y) {
    const s = this.s, dx = x - this.W * this.anchor[0], dy = y - this.H * this.anchor[1], c = Math.cos(-this.rot), n = Math.sin(-this.rot);
    return [this.cx + (c * dx - n * dy) / s, this.cy + (n * dx + c * dy) / s];
  }
  _pinWorld(wx, wy, sx, sy) { // place le point monde (wx,wy) sous l'écran (sx,sy)
    const s = this.s, dx = sx - this.W * this.anchor[0], dy = sy - this.H * this.anchor[1], c = Math.cos(-this.rot), n = Math.sin(-this.rot);
    this.cx = wx - (c * dx - n * dy) / s; this.cy = wy - (n * dx + c * dy) / s;
  }
  setCamera(o, ms) {
    const tgt = { cx: o.u ?? this.cx, cy: o.v ?? this.cy, z: o.z ?? this.z, rot: o.rot ?? this.rot };
    if (!ms) { Object.assign(this, { cx: tgt.cx, cy: tgt.cy, z: tgt.z, rot: tgt.rot }); this.anim = null; return this.redraw(); }
    let dr = tgt.rot - this.rot; dr = Math.atan2(Math.sin(dr), Math.cos(dr));
    this.anim = { t0: performance.now(), ms, from: { cx: this.cx, cy: this.cy, z: this.z, rot: this.rot }, to: { ...tgt, rot: this.rot + dr } };
  }
  _step(t) {
    const a = this.anim, k = Math.min(1, (t - a.t0) / a.ms), e = k < .5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    for (const p of ['cx', 'cy', 'z', 'rot']) this[p] = a.from[p] + (a.to[p] - a.from[p]) * e;
    if (k >= 1) this.anim = null; this.redraw();
  }
  fit(pts, pad, ms) { // pts monde, pad {t,r,b,l} en px
    if (!pts.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const w = Math.max(1, this.W - pad.l - pad.r), h = Math.max(1, this.H - pad.t - pad.b);
    let z = Math.log2(Math.min(w / Math.max(x1 - x0, 400), h / Math.max(y1 - y0, 400)) * WORLD / 256);
    z = Math.max(9, Math.min(17, z));
    const ax = (pad.l + w / 2) / this.W, ay = (pad.t + h / 2) / this.H;
    this.anchor = [ax, ay];
    this.setCamera({ u: (x0 + x1) / 2, v: (y0 + y1) / 2, z, rot: 0 }, ms);
  }
  _tile(store, key, info, buildings) {
    if (store.has(key)) { const t = store.get(key); store.delete(key); store.set(key, t); return t; }
    if (store.size > 450) { let n = 0; for (const k of store.keys()) { store.delete(k); if (++n >= 120) break; } } // les tuiles vues il y a longtemps sont oubliées
    store.set(key, null);
    pack(info[0]).then(b => gunzip(b.slice(info[1], info[1] + info[2]))).then(b => { (this._dq || (this._dq = [])).push([store, key, decodeTileG(b)]); this.dirty = true; })
      .catch(() => setTimeout(() => store.delete(key), 3000));
    return null;
  }
  _img(src, z, x, y, png) { // une photo aérienne (chargée en fond, gardée en mémoire)
    const k = src + z + '/' + x + '/' + y + (png ? 'p' : '');
    let im = this.imgs.get(k);
    if (im) { this.imgs.delete(k); this.imgs.set(k, im); return im.ok ? im : null; }
    if (this.imgs.size > 400) { let n = 0; for (const q of this.imgs.keys()) { this.imgs.delete(q); if (++n >= 100) break; } }
    im = new Image(); im.decoding = 'async';
    im.onload = () => { im.ok = true; this.invalidate(); }; im.onerror = () => { im.bad = true; };
    im.src = satUrl(src, z, x, y, png); this.imgs.set(k, im);
    return null;
  }
  _sources(x, y, T) { // Wallonie, Flandre/Bruxelles, ou les deux sur la frontière linguistique
    let w = false, f = false;
    for (const [a, b] of [[.1, .1], [.9, .1], [.1, .9], [.9, .9], [.5, .5]]) {
      const r = regionAt((x + a) * T, (y + b) * T); if (!r) continue; if (FLAM.has(r)) f = true; else w = true;
    }
    return [w, f];
  }
  _drawSat() {
    const ctx = this.ctx, s = this.s, ax = this.W * this.anchor[0], ay = this.H * this.anchor[1];
    const zr = Math.max(8, Math.min(19, Math.round(this.z + Math.log2(Math.min(2, this.dpr)) - .25)));
    const T = WORLD / 2 ** zr, R = Math.hypot(Math.max(ax, this.W - ax), Math.max(ay, this.H - ay)) / s;
    let shown = 0;
    for (let x = Math.floor((this.cx - R) / T); x <= Math.floor((this.cx + R) / T); x++)
      for (let y = Math.floor((this.cy - R) / T); y <= Math.floor((this.cy + R) / T); y++) {
        const [w, f] = META ? this._sources(x, y, T) : [true, false];
        if (!w && !f) continue;
        const both = w && f;
        for (const src of (w ? ['wa'] : []).concat(f ? ['vl'] : [])) {
          let im = this._img(src, zr, x, y, both && src === 'wa');
          if (im) { ctx.setTransform(...this._mat(x * T, y * T)); ctx.drawImage(im, 0, 0, T, T); shown++; continue; }
          for (let d = 1; d <= 4 && zr - d >= 8; d++) { // en attendant : la photo moins détaillée, agrandie
            const px = x >> d, py = y >> d, k = src + (zr - d) + '/' + px + '/' + py + (both && src === 'wa' ? 'p' : ''), p = this.imgs.get(k);
            if (p && p.ok) { const n = 2 ** d, sw = 256 / n; ctx.setTransform(...this._mat(x * T, y * T)); ctx.drawImage(p, (x - px * n) * sw, (y - py * n) * sw, sw, sw, 0, 0, T, T); break; }
          }
        }
      }
    return shown;
  }
  _mat(ox, oy) {
    const s = this.s, k = s * this.dpr, c = Math.cos(this.rot), n = Math.sin(this.rot), dx = (ox - this.cx) * s, dy = (oy - this.cy) * s;
    return [c * k, n * k, -n * k, c * k, (this.W * this.anchor[0] + c * dx - n * dy) * this.dpr, (this.H * this.anchor[1] + n * dx + c * dy) * this.dpr];
  }
  draw() {
    { const sg = this._signature(); if (sg === this._sig) return; this._sig = sg; }
    const ctx = this.ctx, sat = this.sat && z0ok(this.z), st = sat ? STY.sat : STY[this.style], z = this.z, s = this.s, dpr = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = st.bg; ctx.fillRect(0, 0, this.cv.width, this.cv.height);
    if (sat) this._drawSat();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const ax = this.W * this.anchor[0], ay = this.H * this.anchor[1];
    const R = Math.hypot(Math.max(ax, this.W - ax), Math.max(ay, this.H - ay)) / s;
    const list = []; let missing = false;
    if (META && z >= 12.5) {
      for (let tx = Math.floor((this.cx - R) / TS); tx <= Math.floor((this.cx + R) / TS); tx++)
        for (let ty = Math.floor((this.cy - R) / TS); ty <= Math.floor((this.cy + R) / TS); ty++) {
          const k = tx + '_' + ty, info = META.tiles[k]; if (!info) continue;
          const t = this._tile(this.tiles, k, info); if (t) list.push(t); else missing = true;
        }
    }
    const L = (!META || z < 12.5 || missing) && this.overview ? [this.overview, ...list] : list;
    const fill = (id, color) => { for (const t of L) { const p = t.paths[id]; if (!p) continue; ctx.setTransform(...this._mat(t.ox, t.oy)); ctx.fillStyle = color; if (Array.isArray(p)) for (const q of p) ctx.fill(q); else ctx.fill(p); } };
    const stroke = (id, color, px, dash) => { for (const t of L) { const p = t.paths[id]; if (!p) continue; ctx.setTransform(...this._mat(t.ox, t.oy)); ctx.strokeStyle = color; ctx.lineWidth = px / s; ctx.setLineDash(dash ? dash.map(d => d / s) : []); ctx.stroke(p); } ctx.setLineDash([]); };
    if (!sat) {
      for (const id of [3, 4, 2, 1, 0]) fill(id, st[id]);
      if (z >= 13.5) stroke(11, st[11], Math.max(1, 3 * 2 ** (z - 16)));
      stroke(10, st[10], Math.max(1.3, 14 * 2 ** (z - 16)));
    }
    if (!sat && z >= 15 && META) {
      for (let tx = Math.floor((this.cx - R) / TS); tx <= Math.floor((this.cx + R) / TS); tx++)
        for (let ty = Math.floor((this.cy - R) / TS); ty <= Math.floor((this.cy + R) / TS); ty++) {
          const k = tx + '_' + ty, info = META.btiles[k]; if (!info) continue;
          const t = this._tile(this.btiles, k, info); if (!t || !t.paths[5]) continue;
          ctx.setTransform(...this._mat(t.ox, t.oy)); ctx.globalAlpha = Math.min(1, (z - 15) * 2.5);
          const bp = Array.isArray(t.paths[5]) ? t.paths[5] : [t.paths[5]];
          if (this.tiltK && z >= 15.8) { // vue 3D : bâtiments en relief (murs puis toit décalés vers le haut de l'écran)
            const m = this._mat(t.ox, t.oy), H = Math.min(14, 5 * 2 ** (z - 16)) * (this.dpr || 1);
            ctx.fillStyle = st.bldS; for (const f of [.34, .67]) { ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5] - H * f); for (const q of bp) ctx.fill(q); }
            ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5] - H); ctx.fillStyle = st.bldR || st.bld; for (const q of bp) ctx.fill(q);
            if (z >= 16.3) { ctx.strokeStyle = st.bldS; ctx.lineWidth = 1 / s; for (const q of bp) ctx.stroke(q); }
          } else {
          ctx.fillStyle = st.bld; for (const q of bp) ctx.fill(q);
          if (z >= 16.3) { ctx.strokeStyle = st.bldS; ctx.lineWidth = 1 / s; for (const q of bp) ctx.stroke(q); }
          }
          ctx.globalAlpha = 1;
        }
    }
    stroke(12, st.rail, Math.max(1, 2.6 * 2 ** (z - 16)));
    if (z >= 15) stroke(13, st.rail, 1.2);
    const w = id => Math.max(RMIN[id], RW[id] * 2 ** (z - 16)) * (sat ? .45 : 1);
    for (const id of [28, 27]) if (z >= RZ[id]) stroke(id, st.road[id][0], w(id), id === 28 ? [4, 3] : null);
    const order = [26, 25, 24, 23, 22, 21, 20].filter(id => z >= RZ[id]);
    for (const id of order) { const c = st.road[id][1]; if (c && (z >= 12.5 || id <= 21)) stroke(id, c, w(id) + (z >= 14 ? 2 : 1)); }
    if (sat) for (const id of [26, 25]) if (z >= RZ[id] && z < 15.5) stroke(id, '#00000033', w(id) + 1.2);
    for (const id of order) stroke(id, st.road[id][0], w(id));
    this._drawRoute(st);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._labels(st, list);
    this._marks();
    this._me();
  }
  _drawRoute(st) {
    const r = this.route || {}; const ctx = this.ctx, s = this.s; if (!this.route && !(this.traffic && this.traffic.length)) return;
    const wpx = Math.max(4, Math.min(11, 8 * 2 ** ((this.z - 16) / 2)));
    const draw = (pts, color, px) => {
      if (!pts || pts.length < 2) return;
      const ox = pts[0][0], oy = pts[0][1], p = new Path2D(); p.moveTo(0, 0);
      for (let i = 1; i < pts.length; i++) p.lineTo(pts[i][0] - ox, pts[i][1] - oy);
      ctx.setTransform(...this._mat(ox, oy)); ctx.strokeStyle = color; ctx.lineWidth = px / s; ctx.stroke(p);
    };
    for (const leg of r.done || []) draw(leg, st.done, wpx * .8);
    for (const t of this.traffic || []) { // trafic en direct : orange = ralenti, gris foncé pointillé = fermé
      if (t.closed) { ctx.setLineDash([5 / s, 6 / s]); draw(t.pts, '#4a5a72b3', Math.max(3, wpx * .55)); ctx.setLineDash([]); } else draw(t.pts, '#ff9500d9', wpx + 2);
    }
    for (const leg of r.todo || []) draw(leg, st.routeC, wpx + 3);
    for (const leg of r.todo || []) draw(leg, st.route, wpx);
    if (r.active) { draw(r.active, st.routeC, wpx + 4); draw(r.active, st.route, wpx + 1); }
  }
  _tw(t, font) { const k = font + t; if (!(k in this.tw)) { this.ctx.font = font; this.tw[k] = this.ctx.measureText(t).width; } return this.tw[k]; }
  _labels(st, tiles) {
    const ctx = this.ctx, z = this.z, s = this.s, placed = [], hit = (x0, y0, x1, y1) => { for (const b of placed) if (x0 < b[2] && x1 > b[0] && y0 < b[3] && y1 > b[1]) return true; placed.push([x0, y0, x1, y1]); return false; };
    for (const p of this.pins) { const [x, y] = this.toScreen(p.u, p.v); placed.push([x - 16, y - 34, x + 16, y]); }
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    if (z >= 15.2) {
      const font = '700 12px Manrope, system-ui, sans-serif'; ctx.font = font; let n = 0;
      for (const t of tiles) for (const lb of t.labels) {
        if (n > 70) break; if (lb.c >= 26 && z < 16.3) continue;
        const tw = this._tw(lb.t, font); if (lb.l * s < tw + 18) continue;
        const [x, y] = this.toScreen(lb.x, lb.y); if (x < -50 || y < -20 || x > this.W + 50 || y > this.H + 20) continue;
        let a = lb.a + this.rot; a = Math.atan2(Math.sin(a), Math.cos(a)); if (a > Math.PI / 2) a -= Math.PI; else if (a < -Math.PI / 2) a += Math.PI;
        const hw = (Math.abs(Math.cos(a)) * (tw + 8) + Math.abs(Math.sin(a)) * 14) / 2, hh = (Math.abs(Math.sin(a)) * (tw + 8) + Math.abs(Math.cos(a)) * 14) / 2;
        if (hit(x - hw, y - hh, x + hw, y + hh)) continue;
        ctx.save(); ctx.translate(x, y); ctx.rotate(a);
        ctx.strokeStyle = st.halo; ctx.lineWidth = 3.5; ctx.strokeText(lb.t, 0, 0); ctx.fillStyle = st.txt; ctx.fillText(lb.t, 0, 0); ctx.restore(); n++;
      }
    }
    if (META) for (const [name, rank, u, v] of META.places) {
      if (z < PLACE_Z[rank] || (rank >= 4 && z > 17.5)) continue;
      const [x, y] = this.toScreen(u, v); if (x < -80 || y < -20 || x > this.W + 80 || y > this.H + 20) continue;
      const font = `${rank <= 2 ? 800 : 700} ${PLACE_F[rank]}px Manrope, system-ui, sans-serif`, tw = this._tw(name, font);
      if (hit(x - tw / 2 - 4, y - 9, x + tw / 2 + 4, y + 9)) continue;
      ctx.font = font; ctx.strokeStyle = st.halo; ctx.lineWidth = 4; ctx.strokeText(name, x, y); ctx.fillStyle = rank <= 3 ? st.place : st.txt; ctx.fillText(name, x, y);
    }
  }
  /* vue 3D du GPS : mêmes épingles et radars, mais debout (calque au-dessus de la carte inclinée) */
  _marks() {
    const T = this.T;
    if (!T) { this._nums(); this._cams(); this._pins(); return; }
    const ctx = this.octx; ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); ctx.clearRect(0, 0, T.OW, T.OH);
    const proj = (x, y) => { const p = T.m.transformPoint(new DOMPoint(x - T.ox, y - T.oy, 0, 1)), w = p.w || 1; return [T.L + T.ox + p.x / w, T.Tp + T.oy + p.y / w, 1.5 * Math.max(.55, Math.min(1.25, 1 / w))]; };
    this._nums(ctx, proj); this._cams(ctx, proj); this._pins(ctx, proj);
  }
  _nums(ctx0, proj) { // numéros des maisons autour de l'arrêt (le bon en bleu), debout même en 3D
    const L = this.nums; if (!L || !L.length || this.z < 16.2) return;
    const ctx = ctx0 || this.ctx, fs = this.z >= 17.5 ? 13 : 11, boxes = [];
    const hit = (a, b, c, d) => { for (const q of boxes) if (a < q[2] && c > q[0] && b < q[3] && d > q[1]) return true; boxes.push([a, b, c, d]); return false; };
    const order = L.slice().sort((a, b) => (b.t ? 1 : 0) - (a.t ? 1 : 0));
    ctx.save(); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const n of order) {
      let [x, y] = this.toScreen(n.u, n.v), k = 1; if (proj) { [x, y, k] = proj(x, y); k = Math.min(1.2, k / 1.5); } else if (x < -20 || y < -20 || x > this.W + 20 || y > this.H + 20) continue;
      const f = Math.round((n.t ? fs + 4 : fs) * (proj ? Math.max(.8, k) : 1)); ctx.font = `${n.t ? 700 : 600} ${f}px Grotesk, Inter, system-ui, sans-serif`;
      const w = ctx.measureText(n.l).width + (n.t ? 14 : 6), h = f + (n.t ? 10 : 4);
      if (hit(x - w / 2, y - h / 2, x + w / 2, y + h / 2) && !n.t) continue;
      if (n.t) { ctx.fillStyle = '#1f5eff'; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x - w / 2, y - h / 2, w, h, 7) : ctx.rect(x - w / 2, y - h / 2, w, h); ctx.fill(); ctx.stroke(); ctx.fillStyle = '#ffffff'; ctx.fillText(n.l, x, y + .5); }
      else { const night = /nuit|N$/.test(this.style || ''); ctx.lineWidth = 3; ctx.strokeStyle = night ? '#0e1626' : '#ffffff'; ctx.strokeText(n.l, x, y); ctx.fillStyle = night ? '#c3cddd' : '#4a5a72'; ctx.fillText(n.l, x, y); }
    }
    ctx.restore();
  }
  _cams(ctx0, proj) { // radars : badge carré façon panneau, avec queue vers le point exact (orange = fixe et tronçon, marine = feu rouge)
    const list = typeof this.cams === 'function' ? this.cams() : this.cams; if (!list || !list.length || this.z < 12.5) return;
    const ctx = ctx0 || this.ctx, S0 = this.z >= 15 ? 30 : this.z >= 13.5 ? 25 : 19;
    const one = (u, v, t, fin) => {
      let [x, y] = this.toScreen(u, v), k = 1; if (proj) [x, y, k] = proj(x, y); else if (x < -30 || y < -50 || x > this.W + 30 || y > this.H + 30) return;
      const S = S0 * (proj ? Math.max(.75, k) * 1.1 : 1), R = S * .26, tail = S * .26;
      const bg = fin ? '#ffffff' : t === 'feu' || t === 'police' ? '#0b1b33' : '#f28c28', fg = fin ? '#b85c00' : t === 'feu' || t === 'police' ? '#ffffff' : '#0b1b33';
      ctx.save(); ctx.translate(x, y);
      ctx.beginPath(); ctx.ellipse(0, 0, S * .16, S * .07, 0, 0, 7); ctx.fillStyle = '#0b1b3340'; ctx.fill(); // ombre au sol
      ctx.translate(0, -tail - S / 2);
      const h = S / 2, rr = (p) => { ctx.beginPath(); ctx.moveTo(-h + R, -h); ctx.lineTo(h - R, -h); ctx.quadraticCurveTo(h, -h, h, -h + R); ctx.lineTo(h, h - R); ctx.quadraticCurveTo(h, h, h - R, h);
        ctx.lineTo(p * .55, h); ctx.lineTo(0, h + tail); ctx.lineTo(-p * .55, h); ctx.lineTo(-h + R, h); ctx.quadraticCurveTo(-h, h, -h, h - R); ctx.lineTo(-h, -h + R); ctx.quadraticCurveTo(-h, -h, -h + R, -h); ctx.closePath(); };
      ctx.shadowColor = '#0b1b3359'; ctx.shadowBlur = S * .22; ctx.shadowOffsetY = S * .08;
      rr(S * .38); ctx.fillStyle = '#ffffff'; ctx.fill(); // contour blanc
      ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
      ctx.save(); ctx.scale(.84, .84); ctx.translate(0, -S * .02); rr(S * .3); ctx.fillStyle = bg; ctx.fill(); ctx.restore();
      if (fin) { ctx.lineWidth = Math.max(1.5, S * .07); ctx.strokeStyle = '#f28c28'; ctx.save(); ctx.scale(.84, .84); ctx.translate(0, -S * .02); rr(S * .3); ctx.stroke(); ctx.restore(); }
      const g = S / 30; ctx.fillStyle = fg; ctx.strokeStyle = fg; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      if (fin) { ctx.font = `700 ${Math.round(9.5 * g)}px Grotesk,Inter,system-ui,sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('FIN', 0, .5 * g); }
      else if (t === 'police') { // écusson
        ctx.beginPath(); ctx.moveTo(0, -9 * g); ctx.lineTo(7.5 * g, -6 * g); ctx.lineTo(7.5 * g, 0); ctx.quadraticCurveTo(7 * g, 6.5 * g, 0, 9.5 * g); ctx.quadraticCurveTo(-7 * g, 6.5 * g, -7.5 * g, 0); ctx.lineTo(-7.5 * g, -6 * g); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#f28c28'; ctx.beginPath(); for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? 1.6 * g : 3.8 * g; ctx[i ? 'lineTo' : 'moveTo'](Math.cos(a) * rr, Math.sin(a) * rr + .5 * g); } ctx.closePath(); ctx.fill();
      }
      else if (t === 'feu') { // feu tricolore
        ctx.beginPath(); ctx.roundRect ? ctx.roundRect(-4.5 * g, -9 * g, 9 * g, 18 * g, 3 * g) : ctx.rect(-4.5 * g, -9 * g, 9 * g, 18 * g); ctx.lineWidth = 1.8 * g; ctx.stroke();
        for (const [cy, c] of [[-5, '#ffffff'], [0, '#f28c28'], [5, '#ffffff']]) { ctx.beginPath(); ctx.arc(0, cy * g, 2 * g, 0, 7); ctx.fillStyle = c; ctx.fill(); }
      } else { // boîtier de radar : corps, objectif, flash
        if (t === 'troncon') ctx.translate(0, -2.5 * g);
        ctx.beginPath(); ctx.roundRect ? ctx.roundRect(-9 * g, -6 * g, 18 * g, 12 * g, 3 * g) : ctx.rect(-9 * g, -6 * g, 18 * g, 12 * g); ctx.fill();
        ctx.beginPath(); ctx.arc(-1.5 * g, 0, 4 * g, 0, 7); ctx.fillStyle = bg; ctx.fill();
        ctx.beginPath(); ctx.arc(-1.5 * g, 0, 2.1 * g, 0, 7); ctx.fillStyle = fg; ctx.fill();
        ctx.beginPath(); ctx.arc(5.2 * g, -2.8 * g, 1.3 * g, 0, 7); ctx.fillStyle = bg; ctx.fill();
        if (t === 'troncon') { ctx.lineWidth = 1.8 * g; ctx.beginPath(); ctx.moveTo(-9 * g, 9.5 * g); ctx.lineTo(9 * g, 9.5 * g); ctx.stroke(); ctx.beginPath(); ctx.moveTo(-9 * g, 7.5 * g); ctx.lineTo(-9 * g, 11.5 * g); ctx.moveTo(9 * g, 7.5 * g); ctx.lineTo(9 * g, 11.5 * g); ctx.stroke(); }
      }
      ctx.restore();
    };
    const L = []; for (const c of list) { const t = c.type || 'fixe'; L.push([c.u, c.v, t, false]); if (t === 'troncon' && c.fu != null) L.push([c.fu, c.fv, t, true]); }
    for (const a of L) one(...a);
  }
  _pins(ctx0, proj) {
    const ctx = ctx0 || this.ctx;
    const L = this.pins.map(p => { let [x, y] = this.toScreen(p.u, p.v), k = 1; if (proj) [x, y, k] = proj(x, y); return { p, x, y, k }; });
    if (proj) L.sort((a, b) => a.y - b.y);
    for (const { p, x: x0, y: y0, k } of L) {
      if (x0 < -30 || y0 < -40 || x0 > (proj ? this.T.OW : this.W) + 30 || y0 > (proj ? this.T.OH : this.H) + 40) continue;
      ctx.save(); ctx.translate(x0, y0); ctx.scale(k, k); const x = 0, y = 0;
      if (proj) { ctx.beginPath(); ctx.ellipse(0, 0, 8, 3, 0, 0, 7); ctx.fillStyle = '#00000038'; ctx.fill(); ctx.shadowColor = '#00000052'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 3; }
      if (p.depot) {
        ctx.beginPath(); ctx.arc(x, y, 11, 0, 7); ctx.fillStyle = '#38a8f0'; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = '#fff'; ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.moveTo(x - 5, y + 1); ctx.lineTo(x, y - 4); ctx.lineTo(x + 5, y + 1); ctx.lineTo(x + 5, y + 6); ctx.lineTo(x - 5, y + 6); ctx.fill(); ctx.restore(); continue;
      }
      const big = p.cur ? 1.18 : 1, w = (p.label.length > 3 ? 40 : p.label.length > 2 ? 34 : 28) * big, h = 21 * big;
      ctx.beginPath(); ctx.moveTo(x - 6, y - 12); ctx.lineTo(x, y - 3); ctx.lineTo(x + 6, y - 12); ctx.fillStyle = p.stroke; ctx.fill();
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x - w / 2, y - 11 - h, w, h, 7) : ctx.rect(x - w / 2, y - 11 - h, w, h);
      ctx.fillStyle = p.fill; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = p.stroke; ctx.stroke();
      ctx.fillStyle = p.txt; ctx.font = `800 ${12 * big}px Manrope, system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(p.label, x, y - 11 - h / 2 + .5); ctx.restore();
    }
  }
  _me() {
    const m = this.me; if (!m) return; const ctx = this.ctx, [x, y] = this.toScreen(m.u, m.v);
    if (m.acc) { const r = m.acc / MPU * this.s; if (r > 14) { ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fillStyle = '#34b4ff22'; ctx.fill(); } }
    ctx.save(); ctx.translate(x, y); if (this.tiltK && m.nav) ctx.scale(1.35, 1.35 * this.tiltK); ctx.rotate((m.h || 0) * Math.PI / 180 + this.rot);
    if (m.nav) { // flèche ronde : halo violet, anneau blanc, disque violet, flèche blanche
      const vio = (STY[this.style] || {}).route || '#1f5eff';
      ctx.beginPath(); ctx.arc(0, 0, 40, 0, 7); ctx.fillStyle = vio + '40'; ctx.fill();
      ctx.shadowColor = '#0006'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3;
      ctx.beginPath(); ctx.arc(0, 0, 27, 0, 7); ctx.fillStyle = '#fff'; ctx.fill();
      ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
      ctx.beginPath(); ctx.arc(0, 0, 22, 0, 7); ctx.fillStyle = vio; ctx.fill();
      ctx.beginPath(); ctx.moveTo(0, -14); ctx.lineTo(10, 11); ctx.lineTo(0, 5); ctx.lineTo(-10, 11); ctx.closePath(); ctx.fillStyle = '#fff'; ctx.lineJoin = 'round'; ctx.fill();
    } else {
      ctx.shadowColor = '#0004'; ctx.shadowBlur = 6; ctx.beginPath(); ctx.arc(0, 0, 10, 0, 7); ctx.fillStyle = '#fff'; ctx.fill(); ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.beginPath(); ctx.arc(0, 0, 7.5, 0, 7); ctx.fillStyle = '#1f5eff'; ctx.fill();
      if (m.h != null) { ctx.beginPath(); ctx.moveTo(0, -17); ctx.lineTo(6, -10); ctx.lineTo(-6, -10); ctx.fillStyle = '#1f5eff'; ctx.fill(); }
    }
    ctx.restore();
  }
  _gestures() {
    const cv = this.cv, P = this.ptr;
    const pos = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    cv.addEventListener('pointerdown', e => {
      cv.setPointerCapture(e.pointerId); const p = pos(e); P.set(e.pointerId, p); this.anim = null;
      if (P.size === 1) this.g = { mode: 'pan', last: p, start: p, t: performance.now(), moved: 0 };
      if (P.size === 2) {
        const [a, b] = [...P.values()], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        this.g = { mode: 'pinch', d0: Math.hypot(b[0] - a[0], b[1] - a[1]), a0: Math.atan2(b[1] - a[1], b[0] - a[0]), z0: this.z, r0: this.rot, w: this.toWorld(...m), rotOn: false, moved: 99 };
      }
    });
    cv.addEventListener('pointermove', e => {
      if (!P.has(e.pointerId)) return; const p = pos(e); P.set(e.pointerId, p); const g = this.g; if (!g) return;
      if (g.mode === 'pan' && P.size === 1) {
        g.moved += Math.hypot(p[0] - g.last[0], p[1] - g.last[1]);
        if (g.moved > 6) { const w0 = this.toWorld(...g.last); this._pinWorld(w0[0], w0[1], p[0], p[1]); this.redraw(); this.onMove && this.onMove(); }
        g.last = p;
      } else if (g.mode === 'pinch' && P.size === 2) {
        const [a, b] = [...P.values()], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const d = Math.hypot(b[0] - a[0], b[1] - a[1]), an = Math.atan2(b[1] - a[1], b[0] - a[0]);
        this.z = Math.max(8, Math.min(19, g.z0 + Math.log2(d / g.d0)));
        let da = an - g.a0; da = Math.atan2(Math.sin(da), Math.cos(da));
        if (!g.rotOn && Math.abs(da) > .25) g.rotOn = true;
        if (g.rotOn && this.allowRotate) this.rot = g.r0 + da;
        this._pinWorld(g.w[0], g.w[1], m[0], m[1]); this.redraw(); this.onMove && this.onMove();
      }
    });
    const up = e => {
      if (!P.has(e.pointerId)) return; const p = pos(e); P.delete(e.pointerId); const g = this.g;
      if (g && g.mode === 'pan' && g.moved <= 6 && performance.now() - g.t < 400) {
        const now = performance.now();
        if (!this._tap(p) && now - this.lastTap < 300) { const w = this.toWorld(...p); this.z = Math.min(19, this.z + 1); this._pinWorld(w[0], w[1], p[0], p[1]); this.redraw(); this.onMove && this.onMove(); }
        this.lastTap = now;
      }
      if (P.size === 1) { const q = [...P.values()][0]; this.g = { mode: 'pan', last: q, start: q, t: 0, moved: 99 }; } else if (!P.size) this.g = null;
    };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('wheel', e => {
      e.preventDefault(); const p = pos(e), w = this.toWorld(...p);
      this.z = Math.max(8, Math.min(19, this.z - e.deltaY * (e.ctrlKey ? .01 : .0025)));
      this._pinWorld(w[0], w[1], p[0], p[1]); this.redraw(); this.onMove && this.onMove();
    }, { passive: false });
  }
  _tap(p) {
    let best = null, bd = 30;
    for (const pin of this.pins) { if (pin.depot) continue; const [x, y] = this.toScreen(pin.u, pin.v), d = Math.hypot(x - p[0], y - 20 - p[1]); if (d < bd) { bd = d; best = pin; } }
    if (best && this.onPin) { this.onPin(best.id); return true; }
    return false;
  }
}

/* ---------------- tas binaire ---------------- */
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v, top = v[0], lk = k.pop(), lv = v.pop(), n = k.length;
    if (n) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= lk) break; k[i] = k[c]; v[i] = v[c]; i = c; } k[i] = lk; v[i] = lv; }
    return top;
  }
  peek() { return this.k[0]; }
}

/* ---------------- le moteur d'itinéraire ---------------- */
/* un morceau de réseau routier (une province) : même format TRG2 que l'ancien graph.bin,
   suivi de la liste des carrefours partagés avec les provinces voisines (pour recoller les morceaux) */
function parsePart(buf) {
  const dv = new DataView(buf), q = {};
  q.OX = dv.getUint32(4, true); q.OY = dv.getUint32(8, true); const nN = q.nN = dv.getUint32(12, true), nS = q.nS = dv.getUint32(16, true), nG = q.nG = dv.getUint32(20, true), nl = dv.getUint32(24, true);
  let o = 28; q.names = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, o, nl))); o += nl;
  const al = () => { o = (o + 3) & ~3; };
  const take = (T, n) => { al(); const a = new T(buf, o, n); o += n * T.BYTES_PER_ELEMENT; return a; };
  al(); q.nx = take(Int32Array, nN); q.ny = take(Int32Array, nN); q.sa = take(Uint32Array, nS); q.sb = take(Uint32Array, nS);
  q.sl = take(Uint32Array, nS); q.gs = take(Uint32Array, nS + 1); q.gp = take(Int32Array, nG * 2); q.sn = take(Uint16Array, nS);
  q.sc = take(Uint8Array, nS); q.sf = take(Uint8Array, nS); q.ss = take(Uint8Array, nS); q.sh = take(Uint8Array, nS); q.sw = take(Uint8Array, nS);
  al(); q.border = o + 4 <= buf.byteLength ? take(Uint32Array, take(Uint32Array, 1)[0]) : new Uint32Array(0);
  return q;
}
const grow = (T, a, n) => { const b = new T(n); if (a) b.set(a.subarray(0, Math.min(a.length, n))); return b; };
class Routeur {
  constructor() { this.loaded = []; this.failed = {}; this.pending = new Set(); this.want = null; this.nS = 0; this.nN = 0; }
  load() { // provinces de base (Ma zone + dépôt), puis les voisines au besoin (ensure)
    if (this.p) return this.p;
    return (this.p = (async () => {
      await loadMeta();
      let ids = (this.want && this.want.length ? this.want : REG.home).filter(id => REG.byId[id]);
      if (!ids.length) ids = REG.list.length ? [REG.list[0].id] : [];
      await this._add(ids);
      if (!this.nS) throw new Error('réseau routier introuvable');
      return this;
    })().catch(e => { this.p = null; throw e; }));
  }
  async _add(ids) {
    ids = ids.filter(id => REG.byId[id] && !this.loaded.includes(id));
    const parts = [];
    for (const id of ids) {
      try { parts.push([id, parsePart(await gunzip(await getBuf(REG.byId[id].graph)))]); }
      catch (e) { this.failed[id] = Date.now(); this.err = e.message; }
    }
    if (!parts.length) return false;
    this._merge(parts.map(p => p[1])); this.loaded.push(...parts.map(p => p[0]));
    this._index();
    return true;
  }
  _merge(parts) { // ajoute à la fin : les numéros de tronçons déjà utilisés ne bougent pas
    if (!this.nS) { this.OX = parts[0].OX; this.OY = parts[0].OY; this.names = ['']; this.nmap = new Map([['', 0]]); this.bmap = new Map(); }
    let nN = this.nN, nS = this.nS, nG = this.nS ? this.gs[this.nS] : 0;
    const maps = []; let tN = nN, tS = nS, tG = nG;
    for (const q of parts) {
      if (q.OX !== this.OX || q.OY !== this.OY) throw new Error('morceaux de carte incompatibles');
      const map = new Uint32Array(q.nN), isB = new Uint8Array(q.nN); for (const b of q.border) isB[b] = 1;
      for (let i = 0; i < q.nN; i++) {
        if (isB[i]) { const k = q.nx[i] * 4194304 + q.ny[i]; let g = this.bmap.get(k); if (g === undefined) { g = tN++; this.bmap.set(k, g); } map[i] = g; }
        else map[i] = tN++;
      }
      const nm = new Uint32Array(q.names.length);
      q.names.forEach((s, i) => { let g = this.nmap.get(s); if (g === undefined) { g = this.names.length; this.names.push(s); this.nmap.set(s, g); } nm[i] = g; });
      maps.push([map, nm]); tS += q.nS; tG += q.nG;
    }
    const nx = grow(Int32Array, this.nx, tN), ny = grow(Int32Array, this.ny, tN);
    const sa = grow(Uint32Array, this.sa, tS), sb = grow(Uint32Array, this.sb, tS), sl = grow(Uint32Array, this.sl, tS), gs = grow(Uint32Array, this.gs, tS + 1), gp = grow(Int32Array, this.gp, tG * 2);
    const sn = grow(Uint32Array, this.sn, tS), sc = grow(Uint8Array, this.sc, tS), sf = grow(Uint8Array, this.sf, tS), ss = grow(Uint8Array, this.ss, tS), sh = grow(Uint8Array, this.sh, tS), sw = grow(Uint8Array, this.sw, tS);
    parts.forEach((q, pi) => {
      const [map, nm] = maps[pi];
      for (let i = 0; i < q.nN; i++) { nx[map[i]] = q.nx[i]; ny[map[i]] = q.ny[i]; }
      for (let i = 0; i < q.nS; i++) { const j = nS + i; sa[j] = map[q.sa[i]]; sb[j] = map[q.sb[i]]; sl[j] = q.sl[i]; gs[j] = nG + q.gs[i]; sn[j] = nm[q.sn[i]]; sc[j] = q.sc[i]; sf[j] = q.sf[i]; ss[j] = q.ss[i]; sh[j] = q.sh[i]; sw[j] = q.sw[i]; }
      gp.set(q.gp, nG * 2); nS += q.nS; nG += q.nG; gs[nS] = nG;
    });
    Object.assign(this, { nx, ny, sa, sb, sl, gs, gp, sn, sc, sf, ss, sh, sw, nN: tN, nS: tS });
    this.nn = null;
  }
  _index() {
    const nN = this.nN, nS = this.nS;
    // adjacence sortante
    const deg = new Uint32Array(nN + 1);
    for (let i = 0; i < nS; i++) { if (this.sf[i] & 1) deg[this.sa[i]]++; if (this.sf[i] & 2) deg[this.sb[i]]++; }
    const st = new Uint32Array(nN + 1); for (let i = 0; i < nN; i++) st[i + 1] = st[i] + deg[i];
    const fill = st.slice(0, nN), adj = new Int32Array(st[nN]);
    for (let i = 0; i < nS; i++) { if (this.sf[i] & 1) adj[fill[this.sa[i]]++] = i * 2; if (this.sf[i] & 2) adj[fill[this.sb[i]]++] = i * 2 + 1; }
    this.st = st; this.adj = adj;
    { const b0 = new Int16Array(nS), b1 = new Int16Array(nS), br = (x0, y0, x1, y1) => Math.round(Math.atan2(x1 - x0, -(y1 - y0)) * 180 / Math.PI);
      for (let i = 0; i < nS; i++) { const a = this.sa[i], b = this.sb[i], g0 = this.gs[i], g1 = this.gs[i + 1];
        const fx = g1 > g0 ? this.gp[2 * g0] : this.nx[b], fy = g1 > g0 ? this.gp[2 * g0 + 1] : this.ny[b], lx = g1 > g0 ? this.gp[2 * (g1 - 1)] : this.nx[a], ly = g1 > g0 ? this.gp[2 * (g1 - 1) + 1] : this.ny[a];
        b0[i] = br(this.nx[a], this.ny[a], fx, fy); b1[i] = br(lx, ly, this.nx[b], this.ny[b]); }
      this.b0 = b0; this.b1 = b1; }
    // index spatial des tronçons
    const G = this.grid = new Map(), C = 1024;
    for (let i = 0; i < nS; i++) {
      let x0 = Math.min(this.nx[this.sa[i]], this.nx[this.sb[i]]), x1 = Math.max(this.nx[this.sa[i]], this.nx[this.sb[i]]);
      let y0 = Math.min(this.ny[this.sa[i]], this.ny[this.sb[i]]), y1 = Math.max(this.ny[this.sa[i]], this.ny[this.sb[i]]);
      for (let g = this.gs[i]; g < this.gs[i + 1]; g++) { const x = this.gp[2 * g], y = this.gp[2 * g + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      for (let cx = Math.floor(x0 / C); cx <= Math.floor(x1 / C); cx++) for (let cy = Math.floor(y0 / C); cy <= Math.floor(y1 / C); cy++) {
        const k = cx * 65536 + cy; let a = G.get(k); if (!a) G.set(k, (a = [])); a.push(i);
      }
    }
    // rues à éviter (repérées par leurs extrémités : les numéros changent quand on ajoute une province)
    if (this.avoidKeys) this.avoid = new Set(this.segsOf(this.avoidKeys));
    // temps de parcours (s)
    this.tt = new Float32Array(nS); this.tb = new Float32Array(nS); this.vs = new Float32Array(nS);
    this.setVehicle(this.veh || {});
    this.dist = new Float64Array(nN); this.len = new Float64Array(nN); this.prev = new Int32Array(nN); this.stamp = new Uint32Array(nN); this.gen = 0;
  }
  segKey(i) { return [this.nx[this.sa[i]] + this.OX, this.ny[this.sa[i]] + this.OY, this.nx[this.sb[i]] + this.OX, this.ny[this.sb[i]] + this.OY]; }
  segsOf(keys) {
    const out = []; if (!this.grid) return out;
    for (const k of keys || []) {
      if (!k || k.length < 4) continue;
      const a = this.grid.get(Math.floor((k[0] - this.OX) / 1024) * 65536 + Math.floor((k[1] - this.OY) / 1024)); if (!a) continue;
      for (const i of a) { const s = this.segKey(i); if (s[0] === k[0] && s[1] === k[1] && s[2] === k[2] && s[3] === k[3]) { out.push(i); break; } }
    }
    return out;
  }
  need(pts, pairs) { // provinces utiles : autour de chaque point et le long de la ligne droite entre deux points
    const s = new Set(), add = (u, v) => { for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const id = regionAt(u + dx * TS, v + dy * TS); if (id) s.add(id); } };
    for (const p of pts || []) if (p && p.u != null) add(p.u, p.v);
    for (const [a, b] of pairs || []) {
      if (!a || !b || a.u == null || b.u == null) continue;
      const n = Math.ceil(Math.hypot(b.u - a.u, b.v - a.v) / (TS / 2));
      for (let k = 1; k < n; k++) add(a.u + (b.u - a.u) * k / n, a.v + (b.v - a.v) * k / n);
    }
    return s;
  }
  ensure(pts, pairs) { // false = une province manque : elle se charge en fond, puis onGrow()
    if (!META || !this.nS) return true;
    const now = Date.now(), miss = [...this.need(pts, pairs)].filter(id => !this.loaded.includes(id) && !this.pending.has(id) && !(now - (this.failed[id] || 0) < 60000));
    if (!miss.length) return true;
    miss.forEach(id => this.pending.add(id));
    this.growing = (this.growing || Promise.resolve()).then(() => this._add(miss)).catch(() => false)
      .then(ok => { miss.forEach(id => this.pending.delete(id)); if (ok && this.onGrow) this.onGrow(miss); });
    return false;
  }
  setVehicle(v) { // v : {vmax km/h, f facteur, h hauteur m, w largeur m, heavy}
    this.veh = v; if (!this.tt) return;
    const vmax = v.vmax || 130, f = v.f || 1, h = (v.h || 0) * 10, w = (v.w || 0) * 10;
    for (let i = 0; i < this.nS; i++) {
      let sp = Math.min(this.ss[i], vmax) * f;
      if (v.heavy && this.sc[i] >= 5) sp *= .85;
      this.vs[i] = sp;
      const banned = (h && this.sh[i] && this.sh[i] < h) || (w && this.sw[i] && this.sw[i] < w) || (v.heavy && (this.sf[i] & 16));
      const av = this.avoid && this.avoid.has(i);
      this.tt[i] = banned ? Infinity : this.sl[i] / 10 / (sp / 3.6) * (av ? 25 : 1) + (av ? 300 : 0);
      this.tb[i] = this.tt[i];
      if (this.trF && !banned) { // trafic en direct : bouchon = plus lent, route fermée = presque interdit
        const tf = f => f === Infinity ? this.tt[i] * 40 + 1800 : this.tt[i] * f;
        const f0 = this.trF.get(i * 2), f1 = this.trF.get(i * 2 + 1);
        const b = this.tt[i]; if (f1) this.tb[i] = tf(f1); if (f0) this.tt[i] = tf(f0); if (!f1) this.tb[i] = b;
      }
    }
  }
  _trf(i, dir) { const f = this.trF && this.trF.get(i * 2 + dir); return !f ? 1 : f === Infinity ? 10 : f; }
  routeCost(r, k0) { // temps restant d'un itinéraire avec le trafic actuel, et sans trafic
    let t = 0, free = 0, closed = false;
    for (let k = Math.max(1, (k0 || 0) + 1); k < r.pts.length; k++) {
      const st = r.steps[r.segAt[k]], i = st.seg, dt = (r.cum[k] - r.cum[k - 1]) / (this.vs[i] / 3.6), f = this.trF && this.trF.get(i * 2 + st.dir);
      if (f === Infinity && r.cum[k] - r.cum[k - 1] > 0) closed = true;
      t += dt * this._trf(i, st.dir); free += dt;
    }
    return { t, free, closed };
  }
  freeTime(i) { return this.sl[i] / 10 / ((this.vs[i] || 30) / 3.6); }
  setTraffic(list) { // [{segs:[[i,dir]], f}] ; f = Infinity pour une route fermée
    this.trF = new Map();
    for (const t of list || []) for (const [i, d] of t.segs) { const k = i * 2 + d; this.trF.set(k, Math.max(this.trF.get(k) || 1, t.f)); }
    if (!this.trF.size) this.trF = null;
    this.setVehicle(this.veh || {});
  }
  matchLine(pts) { // tronçons qui suivent une ligne (points monde), avec leur sens
    const out = new Map(); if (!this.grid || !pts || !pts.length) return [];
    const C = 1024, tol = 16 / MPU, one = pts.length === 1;
    const test = (x, y, dx, dy) => {
      const cx0 = Math.floor(x / C), cy0 = Math.floor(y / C), seen = new Set();
      for (let cx = cx0 - 1; cx <= cx0 + 1; cx++) for (let cy = cy0 - 1; cy <= cy0 + 1; cy++) {
        const a = this.grid.get(cx * 65536 + cy); if (!a) continue;
        for (const i of a) {
          if (seen.has(i)) continue; seen.add(i); const P = this.segPts(i, 0);
          for (let q = 1; q < P.length; q++) {
            const ax = P[q - 1][0] - this.OX, ay = P[q - 1][1] - this.OY, ex = P[q][0] - P[q - 1][0], ey = P[q][1] - P[q - 1][1], l2 = ex * ex + ey * ey; if (!l2) continue;
            const t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / l2)); if (Math.hypot(x - ax - t * ex, y - ay - t * ey) > (one ? tol * 2 : tol)) continue;
            if (one) { out.set(i * 2, [i, 0]); out.set(i * 2 + 1, [i, 1]); break; }
            const cos = (ex * dx + ey * dy) / Math.sqrt(l2); if (Math.abs(cos) < .7) continue;
            const d = cos > 0 ? 0 : 1; out.set(i * 2 + d, [i, d]); break;
          }
        }
      }
    };
    if (one) { test(pts[0][0] - this.OX, pts[0][1] - this.OY, 0, 0); return [...out.values()]; }
    for (let k = 1; k < pts.length; k++) {
      const [u0, v0] = pts[k - 1], [u1, v1] = pts[k], L = Math.hypot(u1 - u0, v1 - v0); if (!L) continue;
      const n = Math.max(1, Math.ceil(L * MPU / 20)), dx = (u1 - u0) / L, dy = (v1 - v0) / L;
      for (let s = 0; s <= n; s++) test(u0 + (u1 - u0) * s / n - this.OX, v0 + (v1 - v0) * s / n - this.OY, dx, dy);
    }
    return [...out.values()];
  }
  segPts(i, dir) { // points monde (absolus) du tronçon dans le sens dir
    const a = this.sa[i], b = this.sb[i], pts = [[this.nx[a] + this.OX, this.ny[a] + this.OY]];
    for (let g = this.gs[i]; g < this.gs[i + 1]; g++) pts.push([this.gp[2 * g] + this.OX, this.gp[2 * g + 1] + this.OY]);
    pts.push([this.nx[b] + this.OX, this.ny[b] + this.OY]);
    return dir ? pts.reverse() : pts;
  }
  snap(u, v, avoidFast, hint) { // tronçon le plus proche d'un point monde (préfère la rue de l'adresse)
    const x = u - this.OX, y = v - this.OY, C = 1024; let best = null;
    if (hint && !this.nn) this.nn = this.names.map(n => norm(n));
    const h = hint ? norm(hint.replace(/\s+\d+\s*[a-zA-Z]?(\/.*)?$/, '')) : null;
    for (let r = 0; r <= 4 && (!best || (h && r <= 1)); r++) {
      const cx0 = Math.floor(x / C), cy0 = Math.floor(y / C), seen = new Set();
      for (let cx = cx0 - r; cx <= cx0 + r; cx++) for (let cy = cy0 - r; cy <= cy0 + r; cy++) {
        const a = this.grid.get(cx * 65536 + cy); if (!a) continue;
        for (const i of a) {
          if (seen.has(i) || this.tt[i] === Infinity) continue; seen.add(i);
          const pts = this.segPts(i, 0); let acc = 0;
          for (let k = 1; k < pts.length; k++) {
            const ax = pts[k - 1][0] - this.OX, ay = pts[k - 1][1] - this.OY, bx = pts[k][0] - this.OX, by = pts[k][1] - this.OY;
            const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)) : 0;
            const px = ax + t * dx, py = ay + t * dy; let d = Math.hypot(x - px, y - py) * MPU;
            if (avoidFast && (this.sc[i] <= 1)) d = d * 4 + 60;
            if (h && this.nn[this.sn[i]] !== h) d += 70;
            const segL = Math.sqrt(L2) * MPU;
            if (!best || d < best.d) best = { seg: i, d, px: px + this.OX, py: py + this.OY, along: acc + t * segL, k };
            acc += segL;
          }
        }
      }
    }
    if (best) { // rapporter « along » à la longueur officielle du tronçon
      const pts = this.segPts(best.seg, 0); let tot = 0; for (let k = 1; k < pts.length; k++) tot += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]) * MPU;
      best.f = tot ? best.along / tot : 0;
    }
    return best;
  }
  _starts(sn) { // [node, coût s, longueur m, dir] depuis un point accroché
    const i = sn.seg, L = this.sl[i] / 10, T = this.tt[i], f = sn.f, out = [];
    // en roulant : partir dans le sens opposé à ta marche coûte un demi-tour (évite « faites demi-tour » après une sortie ratée)
    let pen0 = 0, pen1 = 0;
    if (sn.h != null) { const pts = this.segPts(i, 0); if (pts.length > 1) { const a = pts[0], b = pts[pts.length - 1], br = Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180 / Math.PI, d = Math.abs(((sn.h - br + 540) % 360) - 180); if (d > 110) pen0 = 90; else if (d < 70) pen1 = 90; } }
    if (this.sf[i] & 1) out.push([this.sb[i], (1 - f) * T + pen0, (1 - f) * L, 0]);
    if (this.sf[i] & 2) out.push([this.sa[i], f * T + pen1, f * L, 1]);
    return out;
  }
  _ends(sn) { // [node, coût s, longueur m, dir] pour finir sur un point accroché
    const i = sn.seg, L = this.sl[i] / 10, T = this.tt[i], f = sn.f, out = [];
    // côté de la rue : arriver avec l'adresse à droite (on ne traverse pas une grande route)
    let p0 = 0, p1 = 0; if (this.sideOn && sn.right0 != null && (this.sf[i] & 3) === 3) { const pen = this.sc[i] <= 3 ? 75 : this.sc[i] <= 4 ? 40 : 15; if (sn.right0) p1 = pen; else p0 = pen; }
    if (this.sf[i] & 1) out.push([this.sa[i], f * T + p0, f * L, 0]);
    if (this.sf[i] & 2) out.push([this.sb[i], (1 - f) * T + p1, (1 - f) * L, 1]);
    return out;
  }
  _turn(pc, code, deg) { // virage à gauche et demi-tour : coût en secondes (on roule à droite)
    const ip = pc >> 1, op = code >> 1; if (ip === op && deg > 1) return 180;
    const inB = pc & 1 ? this.b0[ip] + 180 : this.b1[ip], outB = code & 1 ? this.b1[op] + 180 : this.b0[op];
    let d = outB - inB; d = ((d % 360) + 540) % 360 - 180;
    if ((this.sf[ip] & 4) || (this.sf[op] & 4)) return 0; // rond-point : jamais pénalisé
    if (d <= -150 || d >= 150) return deg > 1 ? 180 : 20; // demi-tour (sauf impasse)
    if (d <= -45) { const big = Math.min(this.sc[ip], this.sc[op]); return 25 + (big <= 3 ? 35 : big <= 4 ? 15 : 0); } // à gauche, plus cher sur grand axe
    if (d >= 45) return 3; // à droite
    return 0;
  }
  _search(src, tgt, all) {
    const D = this.dist, Lm = this.len, P = this.prev, S = this.stamp, gen = ++this.gen, H = new Heap();
    const tx = tgt ? tgt.px - this.OX : 0, ty = tgt ? tgt.py - this.OY : 0, VMAX = 33;
    const h = n => tgt && !all ? Math.hypot(this.nx[n] - tx, this.ny[n] - ty) * MPU / VMAX : 0;
    for (const [n, c, l] of this._starts(src)) if (S[n] !== gen || c < D[n]) { S[n] = gen; D[n] = c; Lm[n] = l; P[n] = -1; H.push(c + h(n), n); }
    let best = Infinity, bestEnd = null; const ends = tgt ? this._ends(tgt) : [], endMap = new Map(ends.map(e => [e[0], e]));
    if (tgt && src.seg === tgt.seg) { // même tronçon
      const i = src.seg, T = this.tt[i], L = this.sl[i] / 10;
      if ((this.sf[i] & 1) && tgt.f >= src.f) { best = (tgt.f - src.f) * T; bestEnd = { same: 0, len: (tgt.f - src.f) * L }; }
      if ((this.sf[i] & 2) && tgt.f <= src.f && (src.f - tgt.f) * T < best) { best = (src.f - tgt.f) * T; bestEnd = { same: 1, len: (src.f - tgt.f) * L }; }
    }
    const done = new Uint8Array(0);
    while (H.size) {
      const f = H.peek(), n = H.pop(); if (f >= best) break;
      const dn = D[n];
      if (f - h(n) > dn + 1e-6) continue;
      const e = endMap.get(n); if (e && dn + e[1] < best) { best = dn + e[1]; bestEnd = { node: n, e }; }
      const pc = this.turnOn && P[n] >= 0 && S[n] === gen ? P[n] : -1, deg = this.st[n + 1] - this.st[n];
      for (let k = this.st[n]; k < this.st[n + 1]; k++) {
        const code = this.adj[k], i = code >> 1, c0 = code & 1 ? this.tb[i] : this.tt[i]; if (c0 === Infinity) continue; const m = code & 1 ? this.sa[i] : this.sb[i];
        let c = c0; if (pc >= 0) c += this._turn(pc, code, deg); const nd = dn + c;
        if (S[m] !== gen || nd < D[m]) { S[m] = gen; D[m] = nd; Lm[m] = Lm[n] + this.sl[i] / 10; P[m] = code; H.push(nd + h(m), m); }
      }
    }
    return { best, bestEnd, gen };
  }
  route(a, b) { // a, b : {u,v} — avec repli si l'arrêt est accroché à une voie sans accès
    this.ensure([a, b], [[a, b]]);
    let r = this._route1(a, b); if (r) return r;
    if (b.hint) { r = this._route1(a, { ...b, hint: null }); if (r) { r.fallback = 1; return r; } }
    const T = this.snapK(b.u, b.v, 4, 300), Sr = this.snapK(a.u, a.v, 2, 150); let n = 0;
    for (const s0 of Sr) for (const t0 of T) { if (n++ > 6) break; r = this._route1(a, b, { src: { ...s0 }, tgt: { ...t0 } }); if (r) { r.fallback = 2; return r; } }
    // dernier recours : sans fermetures signalées ni limites de gabarit
    if (this.tt && (this.trF || (this.veh && (this.veh.h || this.veh.w || this.veh.heavy)))) {
      const tt = this.tt.slice(), tb = this.tb.slice(), trF = this.trF, veh = this.veh;
      try { this.trF = null; this.setVehicle({ ...veh, h: 0, w: 0, heavy: false }); this.veh = veh; r = this._route1(a, b); if (r) r.fallback = 3; }
      finally { this.tt.set(tt); this.tb.set(tb); this.trF = trF; this.veh = veh; }
      if (r) return r;
    }
    return null;
  }
  snapH(u, v, h) { // en roulant : la rue qui va dans ton sens, pas celle que tu viens de quitter
    const C = this.snapK(u, v, 5, 45); if (!C.length) return null; const rad = Math.PI / 180;
    let best = null;
    for (const c of C) { const pts = this.segPts(c.seg, 0), k = Math.max(1, Math.min(pts.length - 1, c.k || 1)), A = pts[k - 1], B = pts[k];
      const br = Math.atan2(B[0] - A[0], -(B[1] - A[1])) / rad, df = Math.abs(((h - br + 540) % 360) - 180), dev = Math.min(df, 180 - df);
      const sc = c.d + (dev > 55 ? 30 : dev > 30 ? 10 : 0); if (!best || sc < best.sc) best = { c, sc }; }
    if (!best) return null; const r = { ...best.c }; delete r.f; delete r.along; return r.d <= 45 ? r : null;
  }
  snapK(u, v, k, maxM) { // les k tronçons praticables les plus proches (un par tronçon)
    const x = u - this.OX, y = v - this.OY, C = 1024, best = new Map();
    if (!this.grid) return [];
    for (let r = 0; r <= 2; r++) {
      const cx0 = Math.floor(x / C), cy0 = Math.floor(y / C);
      for (let cx = cx0 - r; cx <= cx0 + r; cx++) for (let cy = cy0 - r; cy <= cy0 + r; cy++) {
        const a = this.grid.get(cx * 65536 + cy); if (!a) continue;
        for (const i of a) {
          if (this.tt[i] === Infinity && this.tb[i] === Infinity) continue;
          const pts = this.segPts(i, 0); let acc = 0, tot = 0, bi = null;
          for (let q = 1; q < pts.length; q++) tot += Math.hypot(pts[q][0] - pts[q - 1][0], pts[q][1] - pts[q - 1][1]) * MPU;
          for (let q = 1; q < pts.length; q++) {
            const ax = pts[q - 1][0] - this.OX, ay = pts[q - 1][1] - this.OY, bx = pts[q][0] - this.OX, by = pts[q][1] - this.OY;
            const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)) : 0;
            const px = ax + t * dx, py = ay + t * dy, d = Math.hypot(x - px, y - py) * MPU, segL = Math.sqrt(L2) * MPU;
            if (!bi || d < bi.d) bi = { seg: i, d, px: px + this.OX, py: py + this.OY, along: acc + t * segL, k: q };
            acc += segL;
          }
          if (bi && bi.d <= maxM) { bi.f = tot ? bi.along / tot : 0; const o = best.get(i); if (!o || bi.d < o.d) best.set(i, bi); }
        }
      }
    }
    return [...best.values()].sort((p, q) => p.d - q.d).slice(0, k);
  }
  _route1(a, b, o) {
    const src = (o && o.src) || (a.h != null && this.snapH(a.u, a.v, a.h)) || this.snap(a.u, a.v, a.avoidFast !== false, a.hint), tgt = (o && o.tgt) || this.snap(b.u, b.v, true, b.hint);
    if (!src || !tgt) return null;
    if (a.h != null) src.h = a.h;
    { const pts = this.segPts(tgt.seg, 0), k = Math.max(1, Math.min(pts.length - 1, tgt.k || 1)), A = pts[k - 1], B = pts[k];
      const dx = B[0] - A[0], dy = B[1] - A[1], wx = b.u - tgt.px, wy = b.v - tgt.py;
      if (Math.hypot(wx, wy) * MPU > 3 && (dx || dy)) tgt.right0 = dx * wy - dy * wx > 0; }
    const { best, bestEnd } = this._search(src, tgt);
    if (!bestEnd) return null;
    const endDir = bestEnd.same != null ? bestEnd.same : bestEnd.e[3];
    const side = tgt.right0 == null ? null : ((endDir === 0) === tgt.right0 ? 'droite' : 'gauche');
    // reconstruire la suite de tronçons
    const steps = [];
    if (bestEnd.same != null) steps.push({ seg: src.seg, dir: bestEnd.same, f0: src.f, f1: tgt.f });
    else {
      const chain = []; let n = bestEnd.node;
      while (this.prev[n] !== -1 && this.stamp[n] === this.gen) { const code = this.prev[n], i = code >> 1; chain.push({ seg: i, dir: code & 1 }); n = code & 1 ? this.sb[i] : this.sa[i]; }
      chain.reverse();
      const st0 = this._starts(src).find(s => s[0] === n);
      steps.push({ seg: src.seg, dir: st0 ? st0[3] : 0, f0: src.f, f1: st0 && st0[3] ? 0 : 1 });
      for (const c of chain) steps.push({ seg: c.seg, dir: c.dir, f0: c.dir ? 1 : 0, f1: c.dir ? 0 : 1 });
      steps.push({ seg: tgt.seg, dir: bestEnd.e[3], f0: bestEnd.e[3] ? 1 : 0, f1: tgt.f });
    }
    const r = this._build(steps, src, tgt, best); if (r) r.side = side; return r;
  }
  _partial(i, dir, f0, f1) { // points du tronçon i entre les fractions f0→f1 (sens dir)
    const pts = this.segPts(i, 0), cum = [0];
    for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
    const T = cum[cum.length - 1] || 1, at = f => { const d = f * T; let k = 1; while (k < cum.length - 1 && cum[k] < d) k++; const t = (d - cum[k - 1]) / ((cum[k] - cum[k - 1]) || 1); return [pts[k - 1][0] + t * (pts[k][0] - pts[k - 1][0]), pts[k - 1][1] + t * (pts[k][1] - pts[k - 1][1]), k]; };
    const lo = Math.min(f0, f1), hi = Math.max(f0, f1), A = at(lo), B = at(hi), out = [[A[0], A[1]]];
    for (let k = A[2]; k < B[2]; k++) out.push(pts[k]);
    out.push([B[0], B[1]]);
    return f0 > f1 ? out.reverse() : out;
  }
  _build(steps, src, tgt, time) {
    const pts = [], cum = [], segAt = []; // segAt : index du step pour chaque point
    const push = (p, si) => { const l = pts.length; if (l && Math.abs(pts[l - 1][0] - p[0]) < .01 && Math.abs(pts[l - 1][1] - p[1]) < .01) return; cum.push(l ? cum[l - 1] + Math.hypot(p[0] - pts[l - 1][0], p[1] - pts[l - 1][1]) * MPU : 0); pts.push(p); segAt.push(si); };
    const junction = [];
    steps.forEach((s, si) => {
      const p = (s.f0 === 0 || s.f0 === 1) && (s.f1 === 0 || s.f1 === 1) && si > 0 && si < steps.length - 1 ? this.segPts(s.seg, s.dir) : this._partial(s.seg, s.dir, s.f0, s.f1);
      if (si > 0) junction.push(pts.length - 1);
      for (const q of p) push(q, si);
    });
    const tcum = []; { let t = 0; for (let k = 0; k < pts.length; k++) { if (k) { const st = steps[segAt[k]], i = st.seg; t += (cum[k] - cum[k - 1]) / (this.vs[i] / 3.6) * this._trf(i, st.dir); } tcum.push(t); } }
    const r = { pts, cum, tcum, len: cum[cum.length - 1] || 0, time: tcum[tcum.length - 1] || time, steps, segAt };
    r.man = this._maneuvers(r, junction);
    return r;
  }
  _bear(pts, k, dirn, minD) { // cap (°) au point k, vers l'avant (dirn=1) ou l'arrière (-1)
    let j = k, d = 0;
    while (j + dirn >= 0 && j + dirn < pts.length && d < minD) { d += Math.hypot(pts[j + dirn][0] - pts[j][0], pts[j + dirn][1] - pts[j][1]) * MPU; j += dirn; }
    if (j === k) return null;
    const a = dirn > 0 ? pts[k] : pts[j], b = dirn > 0 ? pts[j] : pts[k];
    return Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180 / Math.PI;
  }
  _nodeOut(n) { const out = []; for (let k = this.st[n]; k < this.st[n + 1]; k++) out.push(this.adj[k]); return out; }
  _maneuvers(r, junction) {
    const M = [], steps = r.steps, name = s => this.names[this.sn[s.seg]] || '';
    M.push({ type: 'depart', name: name(steps[0]), at: 0, k: 0 });
    let rb = null;
    for (let j = 0; j < junction.length; j++) {
      const k = junction[j], A = steps[j], B = steps[j + 1];
      const node = A.dir ? this.sa[A.seg] : this.sb[A.seg];
      const inB = this._bear(r.pts, k, -1, 15), outB = this._bear(r.pts, k, 1, 15);
      if (inB == null || outB == null) continue;
      let d = outB - inB; d = ((d + 540) % 360) - 180;
      const aRb = this.sf[A.seg] & 4, bRb = this.sf[B.seg] & 4, outs = this._nodeOut(node);
      const others = outs.filter(c => (c >> 1) !== B.seg && (c >> 1) !== A.seg);
      if (!aRb && bRb) { rb = { at: r.cum[k], k, exits: 0, inB }; continue; }
      if (aRb && bRb) { if (rb) rb.exits += others.filter(c => !(this.sf[c >> 1] & 4)).length; continue; }
      if (aRb && !bRb) { if (rb) { let ang = outB - rb.inB; ang = ((ang + 540) % 360) - 180; M.push({ type: 'rb', exit: rb.exits + 1, name: name(B), at: rb.at, k: rb.k, ang }); } rb = null; continue; }
      const nA = name(A), nB = name(B), clsA = this.sc[A.seg], clsB = this.sc[B.seg], linkB = this.sf[B.seg] & 8, linkA = this.sf[A.seg] & 8;
      const ad = Math.abs(d), side = d > 0 ? 'droite' : 'gauche';
      if (!others.length && (ad < 50 || nA === nB)) continue; // simple courbe
      let m = null;
      let dest = nB; if (linkB) for (let q = j + 1; q < steps.length; q++) if (!(this.sf[steps[q].seg] & 8)) { dest = name(steps[q]); break; }
      if (linkB && !linkA && clsA <= 1) m = { type: 'exit', mod: side, name: dest };
      else if (linkB && !linkA) m = { type: 'ramp', mod: ad < 20 ? 'droit' : side, name: dest };
      else if (ad >= 150) m = { type: 'uturn', name: nB };
      else if (ad >= 110) m = { type: 'turn', mod: 'sharp-' + side, name: nB };
      else if (ad >= 45) m = { type: 'turn', mod: side, name: nB };
      else if (ad >= 20) { if (others.length) m = { type: 'turn', mod: 'slight-' + side, name: nB }; else if (nA !== nB) m = { type: 'continue', name: nB }; }
      else if (nA !== nB && nB && others.length) m = { type: 'continue', name: nB };
      if (linkA && !linkB && clsB <= 1) m = { type: 'merge', name: nB };
      if (m) {
        m.at = r.cum[k]; m.k = k; const pv = M[M.length - 1];
        if (pv && pv.type !== 'depart' && m.at - pv.at < 25 && (pv.name === m.name || m.type === 'continue')) continue;
        M.push(m);
      }
    }
    M.push({ type: 'arrive', at: r.len, k: r.pts.length - 1 });
    return M;
  }
  matrix(points) { // temps (s) et distances (m) entre tous les points {u,v}
    this.ensure(points, points.slice(1).map(p => [points[0], p]));
    const sn = points.map(p => this.snap(p.u, p.v, true, p.hint)), n = points.length;
    const T = [...Array(n)].map(() => new Float64Array(n)), L = [...Array(n)].map(() => new Float64Array(n));
    for (let i = 0; i < n; i++) {
      if (!sn[i]) continue; const { gen } = this._search(sn[i], null, true);
      for (let j = 0; j < n; j++) {
        if (i === j || !sn[j]) continue; let bt = Infinity, bl = 0;
        for (const [node, c, l] of this._ends(sn[j])) if (this.stamp[node] === gen && this.dist[node] + c < bt) { bt = this.dist[node] + c; bl = this.len[node] + l; }
        if (sn[i].seg === sn[j].seg) { const s = sn[i].seg, Ts = this.tt[s], Ls = this.sl[s] / 10, df = sn[j].f - sn[i].f; if ((this.sf[s] & 1) && df >= 0 && df * Ts < bt) { bt = df * Ts; bl = df * Ls; } if ((this.sf[s] & 2) && df <= 0 && -df * Ts < bt) { bt = -df * Ts; bl = -df * Ls; } }
        T[i][j] = bt; L[i][j] = bl;
      }
    }
    return { T, L };
  }
}

/* texte des manœuvres */
const ORD = n => n === 1 ? '1re' : n + 'e';
function manText(m, short) {
  const on = m.name ? (short ? '' : ' sur ' + m.name) : '';
  switch (m.type) {
    case 'depart': return m.name ? 'Partez sur ' + m.name : 'Partez';
    case 'arrive': return 'Vous êtes arrivé';
    case 'rb': return `Au rond-point, prenez la ${ORD(m.exit)} sortie` + (m.name && !short ? ' vers ' + m.name : '');
    case 'exit': return 'Prenez la sortie à ' + m.mod + (m.name && !short ? ' vers ' + m.name : '');
    case 'ramp': return 'Prenez la bretelle' + (m.name && !short ? ' vers ' + m.name : '');
    case 'merge': return 'Rejoignez ' + (m.name || 'la voie rapide');
    case 'uturn': return 'Faites demi-tour' + on;
    case 'continue': return 'Continuez' + on;
    case 'turn': {
      const [k, side] = m.mod.includes('-') ? m.mod.split('-') : ['', m.mod];
      return (k === 'slight' ? 'Serrez à ' : k === 'sharp' ? 'Tournez franchement à ' : 'Tournez à ') + side + on;
    }
  }
  return '';
}

/* ---------------- adresses ---------------- */
/* abréviations belges → forme complète (après normalisation : minuscules, sans accents ni ponctuation) */
const ABR = { av: 'avenue', ave: 'avenue', bd: 'boulevard', bld: 'boulevard', bvd: 'boulevard', boul: 'boulevard', ch: 'chaussee', chee: 'chaussee', chss: 'chaussee', chaus: 'chaussee',
  pl: 'place', r: 'rue', st: 'saint', ste: 'sainte', sts: 'saints', imp: 'impasse', all: 'allee', qu: 'quai', rte: 'route', chem: 'chemin', che: 'chemin', sq: 'square', pass: 'passage',
  res: 'residence', gd: 'grand', gde: 'grande', gds: 'grands', pt: 'petit', pte: 'petite', dr: 'docteur', gen: 'general', gal: 'general', lt: 'lieutenant', prof: 'professeur',
  bourgm: 'bourgmestre', nd: 'notre dame', esp: 'esplanade', prom: 'promenade', sent: 'sentier', ham: 'hameau', cite: 'cite', rpt: 'rond point', chau: 'chaussee', chss: 'chaussee', dom: 'domaine', dne: 'domaine', rlle: 'ruelle', sen: 'sentier' };
const KIND = new Set(['rue', 'avenue', 'boulevard', 'chaussee', 'place', 'chemin', 'route', 'impasse', 'allee', 'quai', 'square', 'passage', 'sentier', 'residence', 'cite', 'clos', 'drève', 'dreve', 'voie', 'cour', 'parc', 'esplanade', 'promenade', 'domaine', 'ruelle', 'chasse', 'venelle', 'hameau', 'lotissement', 'cour']);
const STOP = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'l', 'd', 'a', 'au', 'aux', 'et', 'sur', 'en']);
const nrmA = s => norm(s).split(' ').map(w => ABR[w] || w).join(' ').split(' ').filter(Boolean);
function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let p = new Array(b.length + 1), c = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) p[j] = j;
  for (let i = 1; i <= a.length; i++) {
    c[0] = i; let m = i;
    for (let j = 1; j <= b.length; j++) { c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); if (c[j] < m) m = c[j]; }
    if (m > max) return max + 1; [p, c] = [c, p];
  }
  return p[b.length];
}
/* ressemblance d'un mot tapé/lu avec un mot de nom de rue (0…1), tolère fautes et saisie incomplète */
function wsim(w, t, partial) {
  if (w === t) return 1;
  if (partial && w.length >= 2 && t.startsWith(w)) return .9 + .1 * w.length / t.length;
  if (/^\d+$/.test(w) || /^\d+$/.test(t)) return 0;
  const mx = w.length <= 3 ? 0 : w.length <= 5 ? 1 : w.length <= 8 ? 2 : 3;
  if (!mx) return 0;
  const d = lev(w, t, mx); if (d <= mx) return Math.max(0, 1 - d / Math.max(w.length, t.length)) * .97;
  if (partial && t.length > w.length) { const d2 = lev(w, t.slice(0, w.length), mx); if (d2 <= mx) return Math.max(0, 1 - d2 / w.length) * .85; }
  return 0;
}
class Adresses {
  constructor() { this.loaded = []; this.failed = {}; this.pending = new Set(); this.want = null; this.cities = {}; this.byPc = {}; this.streets = null; }
  load() { // adresses des provinces de « Ma zone » ; les autres arrivent quand un code postal d'ailleurs est lu (ensure)
    return this.p || (this.p = (async () => {
      await loadMeta();
      let ids = (this.want && this.want.length ? this.want : REG.home).filter(id => REG.byId[id]);
      if (!ids.length && REG.list.length) ids = [REG.list[0].id];
      await this._add(ids);
      if (!this.streets) throw new Error('adresses introuvables');
      return this;
    })().catch(e => { this.p = null; throw e; }));
  }
  async _add(ids) {
    ids = ids.filter(id => REG.byId[id] && !this.loaded.includes(id)); let ok = false;
    for (const id of ids) {
      try {
        const d = JSON.parse(new TextDecoder().decode(await gunzip(await getBuf(REG.byId[id].addr))));
        for (const [k, c] of Object.entries(d.cities)) if (!(k in this.cities)) this.cities[k] = c;
        const add = d.streets.map(s => { const o = { name: s[0], pc: s[1], u: s[2], v: s[3], nums: s[4], city: d.cities[s[1]] || '' }; o.toks = nrmA(o.name); o.ctoks = nrmA(o.city); (this.byPc[o.pc] = this.byPc[o.pc] || []).push(o); return o; });
        this.streets = this.streets ? this.streets.concat(add) : add; this.loaded.push(id); ok = true;
      } catch (e) { this.failed[id] = Date.now(); }
    }
    return ok;
  }
  ensure(pcs) { // false = la province de ce code postal n'est pas encore chargée (elle arrive, puis onGrow)
    if (!this.streets) return true;
    const now = Date.now(), miss = regionsOfPcs(pcs).filter(id => !this.loaded.includes(id) && !this.pending.has(id) && !(now - (this.failed[id] || 0) < 60000));
    if (!miss.length) return true;
    miss.forEach(id => this.pending.add(id));
    this.growing = (this.growing || Promise.resolve()).then(() => this._add(miss)).catch(() => false)
      .then(ok => { miss.forEach(id => this.pending.delete(id)); if (ok && this.onGrow) this.onGrow(miss); });
    return false;
  }
  _score(words, cwords, s, partial) {
    let sum = 0, wt = 0, streetHit = 0, cityBonus = 0;
    for (let i = 0; i < words.length; i++) {
      const w = words[i], stop = STOP.has(w), k = stop ? .3 : 1, last = partial && i === words.length - 1;
      let best = 0; for (const t of s.toks) { const v = wsim(w, t, last); if (v > best) best = v; }
      if (best < .6 && !stop) { // mot de la ville (« rue neuve jumet ») : petit bonus, ne remplace pas la rue
        let cb = 0; for (const t of s.ctoks) { const v = wsim(w, t, last); if (v > cb) cb = v; }
        if (cb >= .8) { cityBonus += .04; continue; }
      }
      sum += best * k; wt += k; if (best >= .6 && !stop && !KIND.has(w)) streetHit++;
    }
    if (!wt || (!streetHit && words.some(w => !STOP.has(w) && !KIND.has(w)))) return 0;
    let sc = sum / wt + cityBonus;
    const sig = s.toks.filter(t => !STOP.has(t)).length, sigQ = words.filter(w => !STOP.has(w)).length;
    if (sig > sigQ) sc -= .03 * (sig - sigQ);
    for (const c of cwords) { let cb = 0; for (const t of s.ctoks) cb = Math.max(cb, wsim(c, t, partial)); sc += cb >= .8 ? .04 : 0; }
    return sc;
  }
  _rank(list, words, cwords, partial, num) {
    const out = [];
    for (const s of list) {
      let sc = this._score(words, cwords, s, partial); if (sc < .62) continue;
      if (num && s.nums.length) { let ex = false; for (let i = 0; i < s.nums.length; i += 3) if (s.nums[i].toLowerCase() === num) { ex = true; break; } sc += ex ? .05 : -.03; } // le numéro existe-t-il vraiment dans cette rue ?
      out.push({ s, sc });
    }
    return out.sort((a, b) => b.sc - a.sc || a.s.name.length - b.s.name.length);
  }
  /* q : texte libre, ou {street, num, pc, city} déjà découpé (manifeste). Ordre : code postal lu → mes zones → toute la région. */
  find(q, zones, opts = {}) {
    if (!this.streets) return { items: [], doubt: false };
    let words, num = null, pc = null, cwords = [];
    if (typeof q === 'string') {
      const toks = nrmA(q);
      words = toks.filter(w => { if (!pc && /^\d{4}$/.test(w) && (this.cities[w] || (num && regionOfPc(w)))) { pc = w; return false; } if (!num && /^\d{1,4}[a-z]?$/.test(w)) { num = w; return false; } return true; });
    } else {
      words = nrmA(q.street || ''); num = q.num ? String(q.num).toLowerCase() : null; pc = q.pc && this.cities[q.pc] ? q.pc : null; cwords = nrmA(q.city || '');
    }
    if (!words.filter(w => !STOP.has(w)).length) return { items: [], doubt: false };
    if (typeof q !== 'string' && q.pc && !pc && /^\d{4}$/.test(String(q.pc))) pc = String(q.pc); // code d'une province pas encore chargée
    this.ensure([pc, ...(zones || [])]);
    const partial = opts.partial !== false && typeof q === 'string', Z = new Set(zones || []);
    let res = [], scope = 'pc';
    if (pc) res = this._rank(this.byPc[pc] || [], words, cwords, partial, num);
    if (!res.length || res[0].sc < .8) {
      scope = 'zones'; const zl = []; for (const z of Z) if (this.byPc[z] && z !== pc) zl.push(...this.byPc[z]);
      const r2 = this._rank(zl, words, cwords, partial, num); if (r2.length && (!res.length || r2[0].sc > res[0].sc + .05)) res = r2;
    }
    if (!res.length || res[0].sc < .8) {
      scope = 'region'; const r3 = this._rank(this.streets, words, cwords, partial, num);
      if (r3.length && (!res.length || r3[0].sc > res[0].sc + .05)) res = r3;
    }
    const seen = new Set(), uniq = []; for (const r of res) { const k = r.s.name + '|' + r.s.pc; if (!seen.has(k)) { seen.add(k); uniq.push(r); } }
    const top = uniq[0], second = uniq[1];
    const doubt = !top || top.sc < .93 || (second && top.sc - second.sc < .06);
    for (const r of uniq) r.sc = Math.min(1, r.sc);
    const pick = doubt ? uniq.filter(r => r.sc >= top.sc - .12).slice(0, opts.max || 3) : uniq.slice(0, 1);
    return { doubt, items: pick.map(r => this._at(r.s, num, r.sc, !Z.has(r.s.pc) && Z.size > 0, pc && r.s.pc !== pc)) };
  }
  _at(s, num, sc, outside, pcFixed) {
    let u = s.u, v = s.v, n = '', exact = !num, approx = false;
    if (num) {
      let best = null;
      for (let i = 0; i < s.nums.length; i += 3) {
        const t = s.nums[i].toLowerCase(); if (t === num) { best = [0, i]; break; }
        const dn = Math.abs(parseInt(t) - parseInt(num)); if (!isNaN(dn) && (!best || dn < best[0])) best = [dn, i];
      }
      if (best) { n = best[0] === 0 ? s.nums[best[1]] : num; u = s.u + s.nums[best[1] + 1]; v = s.v + s.nums[best[1] + 2]; exact = best[0] === 0; approx = !exact; }
      else n = num;
    }
    const addr = s.name + (n ? ' ' + n : '');
    return { label: addr, addr, street: s.name, num: n, cp: s.pc, v: s.city, u, vv: v, lat: v2lat(v), lon: u2lon(u), sc, exact, approx, wanted: num, outside, pcFixed };
  }
  search(q, zones, max = 3) { const r = this.find(q, zones, { max }); r.items.doubt = r.doubt; return r.items; }
}

/* app iPhone (Capacitor) : toute la Belgique est dans l'app, rien à télécharger */
const NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
/* téléchargement hors ligne, province par province */
const CACHE = 'casario-carte-v2', BASE = ['meta.json', 'overview.bin', 'fra.traineddata.gz'];
const fsize = f => (META && META.sizes && META.sizes[f]) || 1;
function regionFiles(id) { const r = REG.byId[id]; return r ? [...r.files, r.graph, r.addr] : []; }
async function cachedSet() { if (!window.caches) return new Set(); const c = await caches.open(CACHE); return new Set((await c.keys()).map(r => r.url.replace(/\.b64\.txt$/, ''))); }
const urlOf = f => new URL(DATA + f, location.href).href;
async function regionStates() { // {id: 'ok' | 'part' | 'no'}
  await loadMeta();
  if (NATIVE) { const o = { _base: true }; REG.list.forEach(r => o[r.id] = 'ok'); return o; } const have = await cachedSet(), out = {};
  for (const r of REG.list) { const fs = regionFiles(r.id), n = fs.filter(f => have.has(urlOf(f))).length; out[r.id] = n === fs.length ? 'ok' : n ? 'part' : 'no'; }
  out._base = BASE.every(f => have.has(urlOf(f)));
  return out;
}
async function downloadRegions(ids, onProgress) {
  await loadMeta();
  if (NATIVE) { onProgress && onProgress(1); return true; }
  const files = [...new Set([...BASE, ...ids.flatMap(regionFiles)])], total = files.reduce((a, f) => a + fsize(f), 0);
  const cache = await caches.open(CACHE); let done = 0;
  for (const f of files) {
    const url = urlOf(f);
    if (!(await cache.match(url)) && !(await cache.match(url + '.b64.txt'))) {
      let r = await fetch(url, { cache: 'reload' }), u = url;
      if (!r.ok && f !== 'meta.json') { u = url + '.b64.txt'; r = await fetch(u, { cache: 'reload' }); }
      if (!r.ok) throw new Error(f); await cache.put(u, r);
    }
    done += fsize(f); onProgress && onProgress(done / total);
  }
  return true;
}
async function removeRegion(id) { // libère la place ; la province reste visible avec du réseau
  if (NATIVE) return;
  if (!window.caches) return; const c = await caches.open(CACHE);
  for (const f of regionFiles(id)) { await c.delete(urlOf(f)); await c.delete(urlOf(f) + '.b64.txt'); }
}
function downloadAll(onProgress) { return loadMeta().then(() => downloadRegions(REG.home, onProgress)); }
async function offlineReady() {
  if (NATIVE) return true;
  try { if (!window.caches) return false; const st = await regionStates(); return st._base && REG.home.every(id => st[id] === 'ok'); } catch (e) { return false; }
}

window.TMoteur = { getBuf, gunzip, norm, ABR, nrmA, Carte, Routeur, Adresses, lon2u, lat2v, u2lon, v2lat, MPU, manText, downloadAll, offlineReady, loadMeta,
  downloadRegions, removeRegion, regionStates, regionOfPc, regionsOfPcs, regionAt, inMap, setHome, REG, CACHE,
  NATIVE, get meta() { return META; }, get regions() { return REG.list; }, get home() { return REG.home; } };
})();
