// 배선도: 부지·어레이·기기·케이블 경로를 캔버스에 그리고, 이동·확대·끌어 옮기기를 처리한다.

import { pointInPolygon } from '../engine/geometry.js';
import { cssVar, h, num } from './dom.js';

const ZONES = 6;
const COL_BUCKETS = [1, 2, 4, 8, 16]; // 집전 회선 수 구간 하한
const COL_WIDTHS = [1.4, 2, 2.7, 3.4, 4.2];
const DC_BUCKETS = [1, 8, 32, 128, 512];
const DC_WIDTHS = [0.8, 1.4, 2.2, 3.2, 4.4];
const COL_SHIFT = 2.5; // 집전 케이블을 비켜 그리는 픽셀
const MV_SHIFT = 2.5; // 내부망 첫 줄을 비켜 그리는 픽셀
// 넓게 볼 때는 큰 줄기만 그린다. 행마다의 DC 스트링 선은 화면에서 행 간격이 [0]픽셀보다 좁으면 숨기고 [1]픽셀부터 다 보인다
const DC_LOD = [13, 21];
// 필지 경계선은 둑이 화면에서 이 픽셀보다 넓게 보일 때만 따로 긋는다(그보다 좁으면 둑·농로·배수로 띠가 곧 경계다)
const PARCEL_LOD = 3;

function bucketOf(count, buckets) {
  let b = 0;
  for (let i = 0; i < buckets.length; i++) if (count >= buckets[i]) b = i;
  return b;
}

export class MapView {
  /**
   * @param root 캔버스를 넣을 요소
   * @param hooks {{ select:(sel:object|null)=>void, moveStation:(id:number,x:number,y:number,done:boolean)=>void,
   *                 moveSub:(x:number,y:number,done:boolean)=>void, editSite:(poly:number[][],done:boolean)=>void,
   *                 toggleParcel:(k:number,j:number)=>void, detail?:(d:{dc:boolean})=>void }}
   *   detail 은 축척에 따라 숨기던 것이 보이게(또는 그 반대로) 바뀔 때 부른다(dc: DC 스트링 선이 보이는지)
   */
  constructor(root, hooks, opts = {}) {
    this.root = root;
    this.hooks = hooks || {};
    this.static = !!opts.static; // 미리보기용: 조작 없이 그리기만 한다
    this.canvas = h('canvas', { class: `map-canvas${this.static ? ' static' : ''}`, tabindex: this.static ? null : '0', role: 'img', 'aria-label': opts.label || '배선도' });
    this.tip = h('div', { class: 'map-tip', hidden: true });
    root.append(this.canvas, this.tip);
    this.ctx = this.canvas.getContext('2d');
    this.layers = { tables: true, zones: false, dc: true, col: true, mv: true, devices: true, labels: true, parcels: true, plan: true };
    this.mode = 'select';
    this.scale = 1;
    this.ox = 0;
    this.oy = 0;
    this.r = null;
    this.sel = null;
    this.hover = null;
    this.drag = null;
    this.pinch = null;
    this.pointers = new Map();
    this.active = false;
    this.bboxKey = '';
    this.editPoly = null;
    this.editHoles = [];
    this.mvScreen = [];
    this.colors = {};
    this.dcShown = true; // 지금 축척에서 DC 스트링 선이 보이는지
    this._frame = 0;
    this._live = null;
    this.readColors();

    const c = this.canvas;
    this._observer = new ResizeObserver(() => this.resize());
    this._observer.observe(root);
    if (this.static) return;
    c.addEventListener('pointerdown', (e) => this.onDown(e));
    c.addEventListener('pointermove', (e) => this.onMove(e));
    c.addEventListener('pointerup', (e) => this.onUp(e));
    c.addEventListener('pointercancel', (e) => this.onUp(e, true));
    c.addEventListener('pointerleave', () => {
      this.active = false;
      this.setHover(null);
    });
    c.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    c.addEventListener('dblclick', (e) => {
      const p = this.local(e);
      this.zoomBy(e.shiftKey ? 1 / 1.6 : 1.6, p.x, p.y);
    });
    c.addEventListener('keydown', (e) => this.onKey(e));
  }

  destroy() {
    this._observer.disconnect();
    if (this._frame) cancelAnimationFrame(this._frame);
    this._frame = 0;
    this.r = null;
  }

  // ── 외부에서 부르는 것 ──────────────────────────────────────────
  setResult(r) {
    this.r = r;
    if (!this.drag || (this.drag.type !== 'vertex' && this.drag.type !== 'hole')) {
      this.editPoly = r.site.poly.map((p) => [p[0], p[1]]);
      this.editHoles = (r.site.holes || []).map((hole) => hole.map((p) => [p[0], p[1]]));
    }
    this.prep();
    const bb = r.site.bbox;
    const key = [bb.minX, bb.minY, bb.maxX, bb.maxY].map((v) => Math.round(v)).join(',');
    if (key !== this.bboxKey && !this.drag) {
      this.bboxKey = key;
      this.fit();
    }
    if (this.sel && this.sel.type === 'station' && this.sel.id >= r.stations.length) this.sel = null;
    if (this.sel && this.sel.type === 'feeder' && this.sel.id >= r.feeders.length) this.sel = null;
    this.draw();
  }

  setLayers(layers) {
    this.layers = { ...this.layers, ...layers };
    this.draw();
  }

  setMode(mode) {
    this.mode = mode;
    this.setHover(null);
    this.canvas.classList.toggle('editing', mode === 'site' || mode === 'parcel');
    this.draw();
  }

  setSelection(sel) {
    this.sel = sel;
    this.draw();
  }

  refreshTheme() {
    this.readColors();
    this.draw();
  }

  fit() {
    if (!this.r) return;
    const W = this.canvas.clientWidth;
    const H = this.canvas.clientHeight;
    if (!W || !H) return;
    const bb = this.r.site.bbox;
    // 가장자리 수배전반의 이름표가 잘리지 않게 좌우 여백을 조금 더 둔다.
    const padX = Math.max(30, Math.min(44, W * 0.06));
    const padY = Math.max(22, Math.min(34, H * 0.06));
    const bw = Math.max(1, bb.maxX - bb.minX);
    const bh = Math.max(1, bb.maxY - bb.minY);
    this.scale = Math.min((W - 2 * padX) / bw, (H - 2 * padY) / bh);
    this.ox = (W - bw * this.scale) / 2 - bb.minX * this.scale;
    this.oy = (H + bh * this.scale) / 2 + bb.minY * this.scale;
    this.draw();
  }

  zoomBy(f, cx, cy) {
    const W = this.canvas.clientWidth;
    const H = this.canvas.clientHeight;
    if (cx == null) cx = W / 2;
    if (cy == null) cy = H / 2;
    const ns = Math.min(40, Math.max(0.02, this.scale * f));
    const k = ns / this.scale;
    this.ox = cx - (cx - this.ox) * k;
    this.oy = cy - (cy - this.oy) * k;
    this.scale = ns;
    this.draw();
  }

  // ── 준비 ────────────────────────────────────────────────────────
  readColors() {
    const names = ['map-bg', 'map-site', 'map-road', 'map-farm', 'map-bund', 'map-drain', 'map-parcel', 'map-plan', 'ink', 'ink-2', 'ink-3', 'surface', 'line-2', 's-dc', 's-col', 's-mv', 'table', 'sel'];
    for (const n of names) this.colors[n] = cssVar(`--${n}`);
    this.colors.zones = [];
    for (let i = 1; i <= ZONES; i++) this.colors.zones.push(cssVar(`--zone-${i}`));
    this.font = cssVar('--mono') || 'monospace';
  }

  prep() {
    const r = this.r;
    const N = r.stations.length;
    // 이웃한 수배전반 구역끼리 다른 색이 되게 칠한다.
    const zone = new Int32Array(N).fill(-1);
    for (let i = 0; i < N; i++) {
      const near = [];
      for (let j = 0; j < N; j++) {
        if (j === i) continue;
        near.push([Math.hypot(r.stations[i].x - r.stations[j].x, r.stations[i].y - r.stations[j].y), j]);
      }
      near.sort((a, b) => a[0] - b[0]);
      const used = new Set();
      for (let k = 0; k < Math.min(5, near.length); k++) if (zone[near[k][1]] >= 0) used.add(zone[near[k][1]]);
      let z = 0;
      while (used.has(z) && z < ZONES - 1) z++;
      zone[i] = used.has(z) ? i % ZONES : z;
    }
    this.zone = zone;

    const depth = r.dims.tableDepth / 2;
    this.tableAll = new Path2D();
    this.tableZones = Array.from({ length: ZONES }, () => new Path2D());
    this.tableByStation = Array.from({ length: N }, () => new Path2D());
    for (let t = 0; t < r.tables.length; t++) {
      const T = r.tables[t];
      const hd = T.d ? T.d / 2 : depth; // 도면에서 읽은 배치는 구조물마다 폭이 다르다
      const dev = r.tableDev[t];
      const st = dev >= 0 && r.devices[dev] ? r.devices[dev].station : -1;
      this.tableAll.rect(T.x0, T.y - hd, T.x1 - T.x0, 2 * hd);
      if (st >= 0) {
        this.tableZones[zone[st]].rect(T.x0, T.y - hd, T.x1 - T.x0, 2 * hd);
        this.tableByStation[st].rect(T.x0, T.y - hd, T.x1 - T.x0, 2 * hd);
      }
    }

    // 부지와 제외 구역을 한 경로에 담아 짝홀(evenodd) 규칙으로 칠하면 제외 구역이 뚫려 보인다
    this.sitePath = new Path2D();
    // 도면에서 읽은 배치는 떨어진 구역마다 둘레가 따로 있다(more)
    for (const ring of [r.site.poly, ...(r.site.holes || []), ...(r.site.more || [])]) {
      ring.forEach((p, i) => (i ? this.sitePath.lineTo(p[0], p[1]) : this.sitePath.moveTo(p[0], p[1])));
      this.sitePath.closePath();
    }
    this.roadPath = new Path2D();
    this.roadWidths = null;
    this.linkPath = null;
    // 도면에 그려진 경계·도로·건물 같은 선(바탕에 옅게 깐다)
    this.planPath = null;
    if (r.site.drawing && r.site.drawing.bg && r.site.drawing.bg.length) {
      this.planPath = new Path2D();
      for (const q of r.site.drawing.bg) {
        this.planPath.moveTo(q[0], q[1]);
        for (let i = 2; i < q.length; i += 2) this.planPath.lineTo(q[i], q[i + 1]);
      }
    }
    const bb = r.site.bbox;
    // 필지로 나눈 배치: 필지 사이 틈을 종류(둑·농로·배수로)별로 따로 그리고, 필지·빠진 필지·남는 자리의 사각형을 준비한다
    this.strips = null;
    this.parcelPath = null;
    this.skipPath = null;
    this.emptyPath = null;
    if (r.site.parcels) {
      this.strips = { bund: new Path2D(), road: new Path2D(), drain: new Path2D() };
      for (const g of r.site.stripsV) {
        this.strips[g.kind].moveTo(g.at, bb.minY);
        this.strips[g.kind].lineTo(g.at, bb.maxY);
      }
      for (const g of r.site.stripsH) {
        this.strips[g.kind].moveTo(bb.minX, g.at);
        this.strips[g.kind].lineTo(bb.maxX, g.at);
      }
      const rects = (list) => {
        const path = new Path2D();
        for (const c of list) path.rect(c.x0, c.y0, c.x1 - c.x0, c.y1 - c.y0);
        return path;
      };
      this.parcelPath = rects(r.site.parcels);
      this.skipPath = rects(r.site.skipped);
      this.emptyPath = rects(r.site.empties);
    } else if (r.site.roadSegs) {
      // 도면에서 읽은 배치: 구조물 사이 빈 곳에서 잡은 길(통로·도로)과, 떨어진 구역을 잇는 선
      // 길은 도면에서 잰 빈 폭대로 그린다(1~8 m, 0.5 m 단위로 묶어서)
      const byWidth = new Map();
      for (const q of r.site.roadSegs) {
        const w = Math.round(Math.min(8, Math.max(1, q[4] || 1)) * 2) / 2;
        if (!byWidth.has(w)) byWidth.set(w, new Path2D());
        byWidth.get(w).moveTo(q[0], q[1]);
        byWidth.get(w).lineTo(q[2], q[3]);
      }
      this.roadWidths = [...byWidth].sort((a, b) => b[0] - a[0]);
      this.linkPath = new Path2D();
      for (const q of r.site.links || []) {
        this.linkPath.moveTo(q[0], q[1]);
        this.linkPath.lineTo(q[2], q[3]);
      }
    } else {
      for (const x of r.site.roadsV) {
        this.roadPath.moveTo(x, bb.minY);
        this.roadPath.lineTo(x, bb.maxY);
      }
      for (const y of r.site.roadsH) {
        this.roadPath.moveTo(bb.minX, y);
        this.roadPath.lineTo(bb.maxX, y);
      }
    }

    this.dcPath = new Path2D();
    const a = r.dcPolys;
    for (let i = 0; i < a.length; i += 6) {
      this.dcPath.moveTo(a[i], a[i + 1]);
      this.dcPath.lineTo(a[i + 2], a[i + 3]);
      this.dcPath.lineTo(a[i + 4], a[i + 5]);
    }
    const b = r.dcRows;
    for (let i = 0; i < b.length; i += 4) {
      this.dcPath.moveTo(b[i], b[i + 1]);
      this.dcPath.lineTo(b[i + 2], b[i + 3]);
    }
    const c = r.dcPartials;
    for (let i = 0; i < c.length; i += 5) {
      this.dcPath.moveTo(c[i], c[i + 1]);
      this.dcPath.lineTo(c[i + 2], c[i + 3]);
    }
    this.dcEdges = DC_BUCKETS.map(() => new Path2D());
    this.colEdges = COL_BUCKETS.map(() => new Path2D());
    for (const e of r.edges) {
      if (e.dc > 0) {
        const p = this.dcEdges[bucketOf(e.dc, DC_BUCKETS)];
        p.moveTo(e.x1, e.y1);
        p.lineTo(e.x2, e.y2);
      }
      if (e.lv > 0) {
        const p = this.colEdges[bucketOf(e.lv, COL_BUCKETS)];
        p.moveTo(e.x1, e.y1);
        p.lineTo(e.x2, e.y2);
      }
    }
    this.colByStation = r.lvByStation.map((arr) => {
      const p = new Path2D();
      for (let i = 0; i < arr.length; i += 5) {
        p.moveTo(arr[i], arr[i + 1]);
        p.lineTo(arr[i + 2], arr[i + 3]);
      }
      return p;
    });
  }

  resize() {
    const c = this.canvas;
    const W = c.clientWidth;
    const H = c.clientHeight;
    if (!W || !H) return;
    const dpr = window.devicePixelRatio || 1;
    const first = c.width === 0 || !this._sized;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
    }
    if (first || this._w !== W || this._h !== H) {
      const hadSize = this._sized;
      this._sized = true;
      this._w = W;
      this._h = H;
      if (this.r && (!hadSize || !this.userMoved)) this.fit();
      else this.draw();
    }
  }

  draw() {
    if (this._frame) return;
    this._frame = requestAnimationFrame(() => {
      this._frame = 0;
      this.render();
    });
  }

  // ── 그리기 ──────────────────────────────────────────────────────
  render() {
    const r = this.r;
    const c = this.canvas;
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth;
    const H = c.clientHeight;
    if (!r || !W || !H) return;
    const s = this.scale;
    const col = this.colors;
    const L = this.layers;
    const k = this.static ? 0.6 : 1; // 미리보기에서는 기호를 작게
    const X = (wx) => this.ox + wx * s;
    const Y = (wy) => this.oy - wy * s;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = col['map-bg'];
    ctx.fillRect(0, 0, W, H);

    // 세계 좌표 (y 는 위가 북쪽). dx·dy 는 화면 픽셀 단위로 살짝 비켜 그릴 때 쓴다.
    const worldSpace = (dx = 0, dy = 0) => ctx.setTransform(dpr * s, 0, 0, -dpr * s, dpr * (this.ox + dx), dpr * (this.oy + dy));
    worldSpace();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.fillStyle = col['map-site'];
    ctx.fill(this.sitePath, 'evenodd');
    ctx.save();
    ctx.clip(this.sitePath, 'evenodd');
    ctx.strokeStyle = col['map-road'];
    ctx.lineCap = 'butt';
    if (this.roadWidths) {
      for (const [w, path] of this.roadWidths) {
        ctx.lineWidth = Math.max(w, 1.5 / s);
        ctx.stroke(path);
      }
    } else {
      ctx.lineWidth = Math.max(r.params.layout.roadWidth, 1.5 / s);
      ctx.stroke(this.roadPath);
    }
    ctx.restore();
    if (this.linkPath) {
      ctx.strokeStyle = col['map-road'];
      ctx.lineWidth = 1.5 / s;
      ctx.setLineDash([6 / s, 5 / s]);
      ctx.stroke(this.linkPath);
      ctx.setLineDash([]);
    }
    if (this.planPath && L.plan) {
      ctx.strokeStyle = col['map-plan'];
      ctx.lineWidth = (this.static ? 0.6 : 1) / s;
      ctx.stroke(this.planPath);
    }
    if (this.strips) {
      // 빠진 필지와 격자의 남는 자리는 부지가 아니므로 바탕 빛으로 덮는다
      ctx.fillStyle = col['map-bg'];
      ctx.fill(this.skipPath);
      ctx.fill(this.emptyPath);
      // 필지 사이와 바깥 줄 너머의 틈: 농로(+용수로)·배수로·둑을 제 폭대로(바깥 것은 부지 경계선 위에 걸쳐 그린다).
      // '필지·둑' 표시를 끄면 모두 도로 빛으로 그린다
      const sp = r.site.parcel;
      ctx.lineCap = 'butt';
      for (const [kind, w, color] of [['road', sp.road, 'map-farm'], ['drain', sp.drain, 'map-drain'], ['bund', sp.bund, 'map-bund']]) {
        ctx.strokeStyle = col[L.parcels ? color : 'map-road'];
        ctx.lineWidth = Math.max(w, 1.5 / s);
        ctx.stroke(this.strips[kind]);
      }
    }
    ctx.lineCap = 'round';
    if (this.strips && (L.parcels || this.mode === 'parcel')) {
      // 빠진 필지: 빗금
      if (r.site.skipped.length) {
        ctx.save();
        ctx.clip(this.skipPath);
        const bb = r.site.bbox;
        const step = Math.max(6 / s, 4);
        const span = bb.maxY - bb.minY;
        ctx.strokeStyle = col['map-parcel'];
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 1 / s;
        ctx.beginPath();
        for (let x = bb.minX - span; x < bb.maxX; x += step) {
          ctx.moveTo(x, bb.minY);
          ctx.lineTo(x + span, bb.maxY);
        }
        ctx.stroke();
        ctx.restore();
        ctx.strokeStyle = col['map-parcel'];
        ctx.lineWidth = 1 / s;
        ctx.setLineDash([5 / s, 4 / s]);
        ctx.stroke(this.skipPath);
        ctx.setLineDash([]);
      }
      // 필지(경지정리 구획) 경계. 넓게 볼 때는 둑·농로·배수로 띠가 곧 경계이므로 따로 긋지 않는다(필지를 고르는 중에는 늘 긋는다)
      ctx.strokeStyle = col['map-parcel'];
      ctx.lineWidth = 1 / s;
      if (this.mode === 'parcel' || r.site.parcel.bund * s >= PARCEL_LOD) ctx.stroke(this.parcelPath);
      if (this.mode === 'parcel') {
        // 필지를 빼는 중: 격자의 남는 자리도 점선으로 보여 준다
        ctx.setLineDash([2 / s, 3 / s]);
        ctx.stroke(this.emptyPath);
        ctx.setLineDash([]);
      }
    }

    const selStation = this.sel && this.sel.type === 'station' ? this.sel.id : -1;
    const selFeeder = this.sel && this.sel.type === 'feeder' ? this.sel.id : -1;
    const dim = selStation >= 0 || selFeeder >= 0;

    if (L.tables) {
      // 필지로 나눈 배치에서는 필지 하나가 곧 수배전반 하나의 구역이라 구역 색을 쓰지 않는다
      if (L.zones && !this.strips) {
        for (let z = 0; z < ZONES; z++) {
          ctx.fillStyle = col.zones[z];
          ctx.fill(this.tableZones[z]);
        }
      } else {
        ctx.fillStyle = col.table;
        ctx.fill(this.tableAll);
      }
    }
    if (selStation >= 0 && this.tableByStation[selStation]) {
      // 고른 수배전반에 물린 구조물(그 수배전반의 구역)을 강조색으로 칠한다
      ctx.fillStyle = col.sel;
      ctx.globalAlpha = 0.55;
      ctx.fill(this.tableByStation[selStation]);
      ctx.globalAlpha = 1;
    }
    // 행마다의 DC 스트링 선은 넓게 볼 때 숨기고, 확대할수록 또렷하게 그린다(행 간격이 화면에서 넓어지는 만큼)
    const rowPx = (r.site.drawing ? r.site.drawing.pitch : r.params.layout.rowPitch) * s;
    const dcFade = Math.min(1, Math.max(0, (rowPx - DC_LOD[0]) / (DC_LOD[1] - DC_LOD[0])));
    const dcShown = dcFade > 0 || r.atStation;
    if (dcShown !== this.dcShown) {
      this.dcShown = dcShown;
      if (this.hooks.detail) this.hooks.detail({ dc: dcShown });
    }
    if (L.dc) {
      ctx.strokeStyle = col['s-dc'];
      if (dcFade > 0) {
        ctx.globalAlpha = (dim ? 0.22 : 0.5) * dcFade;
        ctx.lineWidth = Math.min(1, Math.max(0.5, s * 0.5)) / s;
        ctx.stroke(this.dcPath);
      }
      if (r.atStation) {
        ctx.globalAlpha = dim ? 0.3 : 0.9;
        for (let i = 0; i < this.dcEdges.length; i++) {
          ctx.lineWidth = DC_WIDTHS[i] / s;
          ctx.stroke(this.dcEdges[i]);
        }
      }
      ctx.globalAlpha = 1;
    }
    // 부지 외곽선. 필지로 나눈 배치에서는 바깥 농로·배수로·둑이 테두리이므로 그리지 않는다
    if (!this.strips) {
      ctx.strokeStyle = col['ink-2'];
      ctx.lineWidth = 1.25 / s;
      ctx.stroke(this.sitePath);
    }
    if (L.col) {
      // 같은 도로를 쓰는 내부망 케이블과 겹치지 않게 집전 케이블은 도로 오른쪽·아래로 비켜 그린다.
      worldSpace(COL_SHIFT, COL_SHIFT);
      ctx.strokeStyle = col['s-col'];
      ctx.globalAlpha = dim ? 0.3 : 1;
      for (let i = 0; i < this.colEdges.length; i++) {
        ctx.lineWidth = COL_WIDTHS[i] / s;
        ctx.stroke(this.colEdges[i]);
      }
      ctx.globalAlpha = 1;
      if (selStation >= 0 && this.colByStation[selStation]) {
        ctx.lineWidth = 3.2 / s;
        ctx.stroke(this.colByStation[selStation]);
      }
    }

    // 화면 좌표
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.mvScreen = [];
    if (L.mv) {
      const lanes = Math.min(5, Math.max(1, r.feeders.length));
      for (const g of r.mvSegs) {
        const raw = [];
        for (let i = 0; i < g.pts.length; i += 2) {
          const px = X(g.pts[i]);
          const py = Y(g.pts[i + 1]);
          const n = raw.length;
          if (n >= 2 && Math.abs(raw[n - 2] - px) < 0.01 && Math.abs(raw[n - 1] - py) < 0.01) continue;
          raw.push(px, py);
        }
        if (raw.length < 4) continue;
        // 피더마다 도로 왼쪽·위로 한 줄씩 비켜 그린다(같은 트렌치를 쓰는 피더가 겹치지 않게).
        const shift = -(MV_SHIFT + (g.feeder % lanes) * 2.3) * k;
        for (let i = 0; i < raw.length; i++) raw[i] += shift;
        this.mvScreen.push({ seg: g, pts: raw });
      }
      const widthOf = (g) => (1.8 + Math.min(2.2, Math.sqrt(g.size * g.parallel) / 12)) * (this.static ? 0.75 : 1);
      const strokeAll = (extra, style, alphaOf) => {
        for (const m of this.mvScreen) {
          ctx.globalAlpha = alphaOf(m.seg);
          ctx.strokeStyle = style;
          ctx.lineWidth = widthOf(m.seg) + extra;
          ctx.beginPath();
          ctx.moveTo(m.pts[0], m.pts[1]);
          for (let i = 2; i < m.pts.length; i += 2) ctx.lineTo(m.pts[i], m.pts[i + 1]);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      };
      const alpha = (g) => (selFeeder >= 0 ? (g.feeder === selFeeder ? 1 : 0.2) : selStation >= 0 ? 0.35 : 1);
      strokeAll(2.4 * k, col.surface, (g) => Math.min(0.9, alpha(g)));
      strokeAll(0, col['s-mv'], alpha);
    }

    if (L.devices && !r.atStation) {
      const size = this.static ? 2 : s >= 1.6 ? 5 : s >= 0.8 ? 4 : s >= 0.4 ? 3 : 2; // 넓게 볼수록 작게
      ctx.fillStyle = col['ink-2'];
      ctx.strokeStyle = col.surface;
      ctx.lineWidth = 1;
      for (const d of r.devices) {
        const px = X(d.x);
        const py = Y(d.y);
        if (px < -10 || py < -10 || px > W + 10 || py > H + 10) continue;
        ctx.globalAlpha = selStation >= 0 && d.station !== selStation ? 0.3 : 1;
        ctx.fillRect(px - size / 2, py - size / 2, size, size);
        if (size >= 5) ctx.strokeRect(px - size / 2, py - size / 2, size, size);
      }
      ctx.globalAlpha = 1;
    }

    // 수배전반
    const showLabels = L.labels && !this.static && (s >= 0.28 || r.stations.length <= 24);
    ctx.font = `500 11px ${this.font}`;
    ctx.textBaseline = 'middle';
    const labelBoxes = []; // 이미 적은 이름표 자리(겹치지 않게 피한다)
    const symBoxes = showLabels ? r.stations.map((S) => ({ id: S.id, x: X(S.x) - 7 * k, y: Y(S.y), w: 14 * k })) : []; // 수배전반 기호 자리
    for (const S of r.stations) {
      const px = X(S.x);
      const py = Y(S.y);
      const on = S.id === selStation || (selFeeder >= 0 && S.feeder === selFeeder);
      const faded = dim && !on;
      ctx.globalAlpha = faded ? 0.45 : 1;
      ctx.fillStyle = col.surface;
      ctx.fillRect(px - 7 * k, py - 7 * k, 14 * k, 14 * k);
      ctx.fillStyle = on ? col.sel : col.ink;
      ctx.fillRect(px - 5 * k, py - 5 * k, 10 * k, 10 * k);
      if (S.manual) {
        ctx.strokeStyle = col['s-mv'];
        ctx.lineWidth = 1.5;
        ctx.strokeRect(px - 8 * k, py - 8 * k, 16 * k, 16 * k);
      }
      if (showLabels) {
        const text = stationName(S.id);
        // 수배전반 둘이 붙어 있으면(한 둑을 함께 쓰는 이웃 필지 등) 이름이 겹치지 않게 아래·왼쪽으로 비켜 적는다
        const tw = ctx.measureText(text).width;
        let lx = px + 9;
        let ly = py - 8;
        let free = false;
        for (const [dx, dy] of [[9, -8], [9, 8], [-9 - tw, -8], [-9 - tw, 8], [9, -21], [9, 21]]) {
          lx = px + dx;
          ly = py + dy;
          const hits = (b, gap) => lx < b.x + b.w + gap && lx + tw + gap > b.x && Math.abs(ly - b.y) < 12;
          free = !labelBoxes.some((b) => hits(b, 3)) && !symBoxes.some((b) => b.id !== S.id && hits(b, 1));
          if (free) break;
        }
        // 어디에 적어도 다른 이름표나 기호와 겹치면 적지 않는다(가리키면 이름이 나온다). 고른 수배전반의 이름은 늘 적는다
        if (free || on) {
          if (!free) {
            lx = px + 9;
            ly = py - 8;
          }
          labelBoxes.push({ x: lx, y: ly, w: tw });
          ctx.lineWidth = 3;
          ctx.strokeStyle = col.surface;
          ctx.strokeText(text, lx, ly);
          ctx.fillStyle = col.ink;
          ctx.fillText(text, lx, ly);
        }
      }
    }
    ctx.globalAlpha = 1;

    // 변전소(연계점)
    if (r.substation) {
      const px = X(r.substation.x);
      const py = Y(r.substation.y);
      ctx.fillStyle = col.surface;
      ctx.beginPath();
      ctx.arc(px, py, 11 * k, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = col.ink;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(px, py, 8 * k, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = col['s-mv'];
      ctx.beginPath();
      ctx.arc(px, py, 4 * k, 0, Math.PI * 2);
      ctx.fill();
      if (L.labels && !this.static) {
        ctx.font = `600 11px ${this.font}`;
        ctx.lineWidth = 3;
        ctx.strokeStyle = col.surface;
        ctx.strokeText('S/S', px + 13, py + 10);
        ctx.fillStyle = col.ink;
        ctx.fillText('S/S', px + 13, py + 10);
      }
    }

    if (this.mode === 'site' && this.editPoly) this.renderSiteHandles(ctx, X, Y);
    if (this.mode === 'parcel' && this.hover && this.hover.type === 'cell') {
      // 가리킨 필지 자리
      const c = this.hover.rect;
      ctx.strokeStyle = col.sel;
      ctx.lineWidth = 2;
      ctx.strokeRect(X(c.x0), Y(c.y1), (c.x1 - c.x0) * s, (c.y1 - c.y0) * s);
    }
    this.renderDecor(ctx, W, H);
  }

  renderSiteHandles(ctx, X, Y) {
    this.renderRingHandles(ctx, X, Y, this.editPoly);
    for (const hole of this.editHoles) this.renderRingHandles(ctx, X, Y, hole);
  }

  renderRingHandles(ctx, X, Y, P) {
    const col = this.colors;
    ctx.strokeStyle = col.sel;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    P.forEach((p, i) => (i ? ctx.lineTo(X(p[0]), Y(p[1])) : ctx.moveTo(X(p[0]), Y(p[1]))));
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
    for (let i = 0; i < P.length; i++) {
      const a = P[i];
      const b = P[(i + 1) % P.length];
      const mx = X((a[0] + b[0]) / 2);
      const my = Y((a[1] + b[1]) / 2);
      ctx.fillStyle = col.surface;
      ctx.strokeStyle = col['ink-3'];
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(mx, my, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    for (const p of P) {
      ctx.fillStyle = col.surface;
      ctx.strokeStyle = col.sel;
      ctx.lineWidth = 2;
      ctx.fillRect(X(p[0]) - 5, Y(p[1]) - 5, 10, 10);
      ctx.strokeRect(X(p[0]) - 5, Y(p[1]) - 5, 10, 10);
    }
  }

  /** 축척 막대와 방위표 */
  renderDecor(ctx, W, H) {
    const col = this.colors;
    const r = this.r;
    const steps = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];
    let len = steps[steps.length - 1];
    for (const v of steps) {
      if (v * this.scale >= 64) {
        len = v;
        break;
      }
    }
    const px = len * this.scale;
    const x0 = 14;
    const y0 = H - 16;
    ctx.strokeStyle = col.ink;
    ctx.fillStyle = col.ink;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(x0, y0 - 5);
    ctx.lineTo(x0, y0);
    ctx.lineTo(x0 + px, y0);
    ctx.lineTo(x0 + px, y0 - 5);
    ctx.stroke();
    ctx.font = `500 11px ${this.font}`;
    ctx.textBaseline = 'alphabetic';
    const label = len >= 1000 ? `${len / 1000} km` : `${len} m`;
    ctx.lineWidth = 3;
    ctx.strokeStyle = col['map-bg'];
    ctx.strokeText(label, x0 + px + 6, y0 + 1);
    ctx.fillText(label, x0 + px + 6, y0 + 1);

    if (this.static) return; // 미리보기에는 축척 막대만
    // 방위표. 도면에서 읽은 배치는 행이 가로가 되게 돌려 놓았으므로, 도면의 위쪽을 가리키게 같은 각만큼 돌리고
    // 이름도 북(N) 대신 ‘도면 위’로 적는다(도면의 위쪽이 북쪽인지는 이 자료로 알 수 없다)
    const drawn = r.site.drawing || null;
    const nx = W - 24;
    const ny = 30;
    const a = drawn ? (drawn.rot * Math.PI) / 180 : 0;
    ctx.save();
    ctx.translate(nx, ny + 1);
    ctx.rotate(a);
    ctx.strokeStyle = col.ink;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(0, 11);
    ctx.lineTo(0, -11);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, -15);
    ctx.lineTo(-4.5, -6);
    ctx.lineTo(4.5, -6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.font = `600 10px ${this.font}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText(drawn ? '도면 위' : 'N', nx, ny + 20);
    ctx.textAlign = 'start';
  }

  // ── 상호작용 ────────────────────────────────────────────────────
  local(e) {
    const b = this.canvas.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  }

  world(x, y) {
    return [(x - this.ox) / this.scale, (this.oy - y) / this.scale];
  }

  hitTest(x, y) {
    const r = this.r;
    if (!r) return null;
    const X = (wx) => this.ox + wx * this.scale;
    const Y = (wy) => this.oy - wy * this.scale;
    if (this.mode === 'site' && this.editPoly) {
      // ring: -1 = 부지 경계, 0 이상 = 그 번호의 제외 구역
      const rings = [[-1, this.editPoly], ...this.editHoles.map((hole, hi) => [hi, hole])];
      for (const [ring, P] of rings) {
        for (let i = 0; i < P.length; i++) {
          if (Math.abs(X(P[i][0]) - x) <= 9 && Math.abs(Y(P[i][1]) - y) <= 9) return { type: 'vertex', ring, i };
        }
      }
      for (const [ring, P] of rings) {
        for (let i = 0; i < P.length; i++) {
          const b = P[(i + 1) % P.length];
          if (Math.hypot(X((P[i][0] + b[0]) / 2) - x, Y((P[i][1] + b[1]) / 2) - y) <= 8) return { type: 'mid', ring, i };
        }
      }
      const [wx, wy] = this.world(x, y);
      for (let hi = 0; hi < this.editHoles.length; hi++) if (pointInPolygon(wx, wy, this.editHoles[hi])) return { type: 'hole', ring: hi };
      return null;
    }
    if (this.mode === 'parcel') {
      // 필지를 빼는 중: 격자의 자리(놓인 필지 · 빠진 필지 · 남는 자리)만 가리킨다
      if (!r.site.parcels) return null;
      const [wx, wy] = this.world(x, y);
      for (const [state, list] of [['on', r.site.parcels], ['skip', r.site.skipped], ['empty', r.site.empties]]) {
        for (const c of list) if (wx >= c.x0 && wx <= c.x1 && wy >= c.y0 && wy <= c.y1) return { type: 'cell', k: c.k, j: c.j, state, rect: c };
      }
      return null;
    }
    if (r.substation && Math.hypot(X(r.substation.x) - x, Y(r.substation.y) - y) <= 12) return { type: 'sub' };
    let best = null;
    let bd = 10;
    for (const S of r.stations) {
      const d = Math.max(Math.abs(X(S.x) - x), Math.abs(Y(S.y) - y));
      if (d <= bd) {
        bd = d;
        best = { type: 'station', id: S.id };
      }
    }
    if (best) return best;
    if (this.layers.devices && !r.atStation) {
      bd = 6;
      for (const d of r.devices) {
        const dd = Math.max(Math.abs(X(d.x) - x), Math.abs(Y(d.y) - y));
        if (dd <= bd) {
          bd = dd;
          best = { type: 'device', id: d.id };
        }
      }
      if (best) return best;
    }
    if (this.layers.mv) {
      bd = 5;
      for (const m of this.mvScreen) {
        const d = distToPolyline(x, y, m.pts);
        if (d <= bd) {
          bd = d;
          best = { type: 'mv', seg: m.seg };
        }
      }
    }
    return best;
  }

  onDown(e) {
    if (e.button != null && e.button > 0) return;
    const p = this.local(e);
    this.active = true;
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, p);
    this.setHover(null);
    if (this.pointers.size === 2) {
      const [a, b] = Array.from(this.pointers.values());
      this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale: this.scale };
      this.drag = null;
      return;
    }
    const hit = this.hitTest(p.x, p.y);
    const base = { x0: p.x, y0: p.y, moved: false };
    if (hit && hit.type === 'vertex') this.drag = { ...base, type: 'vertex', ring: hit.ring, i: hit.i };
    else if (hit && hit.type === 'mid') {
      const P = this.ringOf(hit.ring);
      const a = P[hit.i];
      const b = P[(hit.i + 1) % P.length];
      P.splice(hit.i + 1, 0, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      this.drag = { ...base, type: 'vertex', ring: hit.ring, i: hit.i + 1, moved: true };
      this.draw();
    } else if (hit && hit.type === 'hole') {
      const [wx0, wy0] = this.world(p.x, p.y);
      this.drag = { ...base, type: 'hole', ring: hit.ring, wx0, wy0, orig: this.editHoles[hit.ring].map((q) => [q[0], q[1]]) };
    } else if (hit && hit.type === 'station') this.drag = { ...base, type: 'station', id: hit.id };
    else if (hit && hit.type === 'sub') this.drag = { ...base, type: 'sub' };
    else this.drag = { ...base, type: 'pan', ox: this.ox, oy: this.oy, hit };
  }

  onMove(e) {
    const p = this.local(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);
    if (this.pinch && this.pointers.size >= 2) {
      const [a, b] = Array.from(this.pointers.values());
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const target = this.pinch.scale * (d / this.pinch.d);
      this.userMoved = true;
      this.zoomBy(target / this.scale, (a.x + b.x) / 2, (a.y + b.y) / 2);
      return;
    }
    const g = this.drag;
    if (!g) {
      this.setHover(this.hitTest(p.x, p.y), p);
      return;
    }
    if (!g.moved && Math.hypot(p.x - g.x0, p.y - g.y0) < 4) return;
    g.moved = true;
    const [wx, wy] = this.world(p.x, p.y);
    if (g.type === 'pan') {
      this.userMoved = true;
      this.ox = g.ox + (p.x - g.x0);
      this.oy = g.oy + (p.y - g.y0);
      this.draw();
    } else if (g.type === 'station') this.live(() => this.hooks.moveStation(g.id, wx, wy, false));
    else if (g.type === 'sub') this.live(() => this.hooks.moveSub(wx, wy, false));
    else if (g.type === 'vertex') {
      this.ringOf(g.ring)[g.i] = [Math.round(wx), Math.round(wy)];
      this.draw();
      this.live(() => this.emitSite(false));
    } else if (g.type === 'hole') {
      const dx = Math.round(wx - g.wx0);
      const dy = Math.round(wy - g.wy0);
      this.editHoles[g.ring] = g.orig.map((q) => [q[0] + dx, q[1] + dy]);
      this.draw();
      this.live(() => this.emitSite(false));
    }
  }

  ringOf(ring) {
    return ring < 0 ? this.editPoly : this.editHoles[ring];
  }

  emitSite(done) {
    this.hooks.editSite(
      this.editPoly.map((q) => [q[0], q[1]]),
      this.editHoles.map((hole) => hole.map((q) => [q[0], q[1]])),
      done,
    );
  }

  onUp(e, cancelled) {
    const p = this.local(e);
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    const g = this.drag;
    this.drag = null;
    if (!g || cancelled) return;
    const [wx, wy] = this.world(p.x, p.y);
    if (!g.moved) {
      if (g.type === 'station') this.hooks.select({ type: 'station', id: g.id });
      else if (g.type === 'pan') {
        const hit = g.hit;
        if (hit && hit.type === 'cell') this.hooks.toggleParcel(hit.k, hit.j);
        else if (hit && hit.type === 'mv') this.hooks.select({ type: 'feeder', id: hit.seg.feeder });
        else if (hit && hit.type === 'device') this.hooks.select({ type: 'station', id: this.r.devices[hit.id].station });
        else this.hooks.select(null);
      }
      return;
    }
    this._live = null;
    if (g.type === 'station') this.hooks.moveStation(g.id, wx, wy, true);
    else if (g.type === 'sub') this.hooks.moveSub(wx, wy, true);
    else if (g.type === 'vertex' || g.type === 'hole') this.emitSite(true);
  }

  /** 끄는 동안의 재계산은 프레임당 한 번만 */
  live(fn) {
    const pending = this._live;
    this._live = fn;
    if (pending) return;
    requestAnimationFrame(() => {
      const f = this._live;
      this._live = null;
      if (f) f();
    });
  }

  /** 편집 중인 꼭짓점 삭제. 부지는 꼭짓점 4개 이상일 때만, 제외 구역은 3개 남으면 구역째 지운다. */
  removeVertex(ring, i) {
    if (!this.editPoly) return;
    if (ring < 0) {
      if (this.editPoly.length <= 3) return;
      this.editPoly.splice(i, 1);
    } else if (this.editHoles[ring].length <= 3) this.editHoles.splice(ring, 1);
    else this.editHoles[ring].splice(i, 1);
    this.setHover(null);
    this.emitSite(true);
  }

  removeHole(ring) {
    if (!this.editHoles[ring]) return;
    this.editHoles.splice(ring, 1);
    this.setHover(null);
    this.emitSite(true);
  }

  onWheel(e) {
    if (!(e.ctrlKey || e.metaKey || this.active)) return; // 지도를 한 번 누른 뒤에만 휠로 확대(페이지 스크롤 보호)
    e.preventDefault();
    const p = this.local(e);
    this.userMoved = true;
    this.zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), p.x, p.y);
  }

  onKey(e) {
    const step = 60;
    if (e.key === '+' || e.key === '=') this.zoomBy(1.3);
    else if (e.key === '-' || e.key === '_') this.zoomBy(1 / 1.3);
    else if (e.key === '0') {
      this.userMoved = false;
      this.fit();
    } else if (e.key === 'ArrowLeft') this.ox += step;
    else if (e.key === 'ArrowRight') this.ox -= step;
    else if (e.key === 'ArrowUp') this.oy += step;
    else if (e.key === 'ArrowDown') this.oy -= step;
    else if ((e.key === 'Delete' || e.key === 'Backspace') && this.mode === 'site' && this.hover && this.hover.type === 'vertex') this.removeVertex(this.hover.ring, this.hover.i);
    else if ((e.key === 'Delete' || e.key === 'Backspace') && this.mode === 'site' && this.hover && this.hover.type === 'hole') this.removeHole(this.hover.ring);
    else return;
    e.preventDefault();
    this.draw();
  }

  setHover(hit, p) {
    this.hover = hit;
    const tip = this.tip;
    const wasCell = this._cellHover;
    this._cellHover = !!(hit && hit.type === 'cell');
    if (wasCell || this._cellHover) this.draw(); // 가리킨 필지 테두리를 다시 그린다
    if (!hit || !p) {
      tip.hidden = true;
      this.canvas.style.cursor = this.mode === 'site' ? 'crosshair' : '';
      return;
    }
    this.canvas.style.cursor = ['station', 'sub', 'vertex', 'mid', 'hole'].includes(hit.type) ? 'move' : 'pointer';
    const content = this.tipContent(hit);
    if (!content) {
      tip.hidden = true;
      return;
    }
    tip.replaceChildren(...content);
    tip.hidden = false;
    const W = this.canvas.clientWidth;
    const H = this.canvas.clientHeight;
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let tx = p.x + 14;
    let ty = p.y + 14;
    if (tx + tw > W - 6) tx = Math.max(6, p.x - tw - 12);
    if (ty + th > H - 6) ty = Math.max(6, p.y - th - 12);
    tip.style.left = `${tx}px`;
    tip.style.top = `${ty}px`;
  }

  tipContent(hit) {
    const r = this.r;
    const row = (k, v) => h('div', { class: 'tip-row' }, h('span', { class: 'tip-v', text: v }), h('span', { class: 'tip-k', text: k }));
    const colName = r.collector === 'dcMain' ? 'DC 간선' : '저압';
    const devName = r.collector === 'dcMain' ? '접속반' : '인버터';
    if (hit.type === 'station') {
      const S = r.stations[hit.id];
      if (!S) return null;
      const out = [
        h('div', { class: 'tip-t', text: `${stationName(S.id)} · ${num(S.kva / 1000, 2)} MVA` }),
        row(`${devName} (스트링 ${num(S.strings)}개)`, `${num(S.devs.length)}대`),
      ];
      if (S.colLen > 0) out.push(row(`${colName} 회로 길이 합`, `${num(S.colLen / 1000, 2)} km`));
      if (S.feeder >= 0) out.push(row(`피더 (변전소에서 ${S.order + 1}번째)`, `F${S.feeder + 1}`));
      out.push(row(`${r.mvName} 누적 전압강하`, `${num(S.vdMv, 2)} %`));
      out.push(h('div', { class: 'tip-n', text: S.manual ? '수동으로 옮긴 위치 · 끌어서 다시 옮기기' : '끌어서 위치 옮기기 · 눌러서 구역 보기' }));
      return out;
    }
    if (hit.type === 'device') {
      const d = r.devices[hit.id];
      if (!d) return null;
      return [
        h('div', { class: 'tip-t', text: `${devName} ${num(d.id + 1)} → ${stationName(d.station)}` }),
        row('스트링', `${num(d.strings)}개 · ${num(d.kwp, 0)} kWp`),
        row(`${colName} 케이블`, d.colSize ? `${num(d.colSize)}㎟ × ${num(d.colN)}조 · ${num(d.colLen, 0)} m` : '–'),
        row(`전압강하 DC + ${colName}`, `${num(d.vdDc, 2)} + ${num(d.vdCol, 2)} %`),
      ];
    }
    if (hit.type === 'mv') {
      const g = hit.seg;
      const from = g.from < 0 ? 'S/S' : stationName(g.from);
      const to = g.to < 0 ? 'S/S' : stationName(g.to);
      return [
        h('div', { class: 'tip-t', text: `F${g.feeder + 1} · ${from} → ${to}` }),
        row('굵기', `${num(g.size)}㎟ × ${num(g.parallel)}조`),
        row(`설계 전류 (${num(g.kvaDesign / 1000, 1)} MVA)`, `${num(g.Idesign, 0)} A`),
        row('경로 길이', `${num(g.route, 0)} m`),
        row('구간 전압강하', `${num(g.vdPct, 3)} %`),
      ];
    }
    if (hit.type === 'sub') {
      return [
        h('div', { class: 'tip-t', text: '변전소 (연계점)' }),
        row(`${r.mvName} 피더`, `${num(r.feeders.length)}회선`),
        row('집전 용량', `${num(r.feeders.reduce((sum, f) => sum + f.kva, 0) / 1000, 1)} MVA`),
        h('div', { class: 'tip-n', text: '끌어서 위치 옮기기' }),
      ];
    }
    if (hit.type === 'cell') {
      const name = `${hit.j + 1}째 줄 ${hit.k + 1}번째 자리`;
      if (hit.state === 'skip') return [h('div', { class: 'tip-t', text: `빠진 필지 · ${name}` }), h('div', { class: 'tip-n', text: '눌러서 되살리기' })];
      if (hit.state === 'empty') return [h('div', { class: 'tip-t', text: `남는 자리 · ${name}` }), h('div', { class: 'tip-n', text: '눌러서 미리 빼 두기' })];
      return [h('div', { class: 'tip-t', text: `필지 · ${name}` }), h('div', { class: 'tip-n', text: '눌러서 빠진 필지로 표시' })];
    }
    if (hit.type === 'vertex') return [h('div', { class: 'tip-n', text: '끌어서 옮기기 · Delete 로 삭제' })];
    if (hit.type === 'mid') return [h('div', { class: 'tip-n', text: '끌어서 꼭짓점 추가' })];
    if (hit.type === 'hole') return [h('div', { class: 'tip-t', text: '제외 구역' }), h('div', { class: 'tip-n', text: '끌어서 옮기기 · Delete 로 삭제' })];
    return null;
  }
}

export function stationName(id) {
  return `T${String(id + 1).padStart(2, '0')}`;
}

function distToPolyline(x, y, pts) {
  let best = Infinity;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i];
    const ay = pts[i + 1];
    const dx = pts[i + 2] - ax;
    const dy = pts[i + 3] - ay;
    const l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const d = Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
    if (d < best) best = d;
  }
  return best;
}
