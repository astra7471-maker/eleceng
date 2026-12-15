// 도면에서 읽은 배치로 계산한다.
//
// 바깥(도면을 읽는 쪽)이 구조물의 자리와 크기, 얹힌 모듈 수를 넘겨주면 그 자리 그대로 놓는다. 모듈을 새로 깔지 않는다.
// 좌표는 m 이고 행(구조물이 늘어선 방향)이 x 축과 나란하다. 돌아간 도면은 넘겨주는 쪽이 돌려서 준다.
//
// 여기서 정하는 것은 도면에 그려져 있지 않은 것, 곧 케이블이 지나는 길이다.
//   구역  서로 SITE_GAP 넘게 떨어진 구조물 덩어리. 구역마다 둘레 선을 따로 두르고, 구역끼리는 가장 가까운 자리를 선 하나로 잇는다.
//   통로  같은 줄의 구조물 사이가 AISLE_MIN 넘게 비어 있고, 그 빈 칸이 위아래 줄로 이어지는 곳. 그 가운데를 따라 선을 긋는다.
//         행과 통로가 직각이 아닌 배치(줄 끝이 한 줄마다 조금씩 밀린 평행사변형 꼴)가 많다. 그래서 줄을 옆으로 밀어 통로가
//         반듯해지는 좌표(편 좌표 u = x − k·y)에서 통로를 찾고 묶은 뒤, 선의 자리와 길이는 실제 좌표로 되돌린다.
//   동서 도로  위아래 줄 사이가 보통의 행 사이보다 넓게 비어 있는 곳.
//   이음 선  통로가 다른 줄에 막혀 끝나는 자리에서, 그 줄 사이 틈을 따라 옆 통로나 둘레까지 잇는 동서 선.
//   구획  통로와 동서 도로로 갈린 구조물 묶음. 스트링은 구획을 차례로 지나며 구역 안에서 이어 센다(구역을 넘지는 않는다).
// 둘레 선은 구조물 바깥 끝에서 경계 이격(layout.setback)만큼 띄운 선이다. 도면의 부지 경계선을 읽은 것이 아니다.

import { bboxOf, isSimplePolygon, polygonArea, segmentsMeet } from './geometry.js';

/** 구조물 하나를 적는 숫자의 수: 서쪽 끝 x · 가운데 y · 길이 · 평면 폭(남북) · 모듈 수 · 단 수 */
export const DRAWING_STRIDE = 6;
/** 받는 구조물 수의 한도 */
export const DRAWING_LIMIT = 60000;
/** 받는 바탕 선의 꼭짓점 수의 한도 */
const LINE_LIMIT = 40000;

const SITE_GAP = 40; // 이보다 멀리 떨어진 구조물은 다른 구역으로 본다 (m)
const AISLE_MIN = 1.5; // 같은 줄의 구조물 사이가 이보다 넓게 비어 있으면 통로로 본다 (m). 구조물끼리 붙여 놓는 틈(보통 0.5 m 안팎)과 가른다
const ROAD_MAX = 25; // 동서 도로로 보는 틈의 가장 큰 높이(줄 간격의 세 배가 더 크면 그 값) (m). 그보다 높은 빈 곳은 통로의 안쪽이다
const ROAD_WIDE = 3.5; // 빈 폭이 이보다 넓은 길만 차가 다니는 ‘도로’로 세고(내부도로 길이), 좁은 것은 구조물 사이 ‘통로’로 센다 (m)
const ROAD_LEN = 10; // 동서 도로로 보는 가장 짧은 길이 (m)
const IN_TOL = 0.5; // 둘레 선을 곧게 펼 때 구조물 쪽으로 파고들어도 되는 한도 (m)
const OUT_TOL = 3; // 바깥으로 벌어져도 되는 한도 (m)
const KEEP = 4; // 기억해 두는 도면 수

/** 기기를 줄 끝에서 이만큼 띄워 둔다(도로가 그보다 멀 때) (m) */
export const DEVICE_OFF = 3;

const store = new Map();

const median = (list) => {
  if (!list.length) return 0;
  const s = Float64Array.from(list).sort();
  return s[s.length >> 1];
};

function hashOf(values) {
  let h = 0x811c9dc5;
  for (let i = 0; i < values.length; i++) {
    let k = Math.round(values[i] * 100) | 0;
    for (let b = 0; b < 4; b++) {
      h = Math.imul(h ^ (k & 255), 0x01000193);
      k >>>= 8;
    }
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * 받은 도면 배치를 다듬는다. 쓸 수 없으면 null.
 * @param raw {{ v:1, t:number[], key?:string, name?:string, rot?:number, mod?:number[] }}
 *   t    구조물마다 숫자 6개: 서쪽 끝 x, 가운데 y, 길이, 평면 폭, 모듈 수, 단 수
 *   rot  도면에서 행이 x 축과 이루던 각(°). 화면에 알리는 데만 쓴다
 *   mod  모듈의 평면 크기 [행 방향, 그 직각] (m)
 *   bg   바탕에 옅게 깔 도면의 선(경계·도로·건물). 선마다 [첫 점 x, y, 다음 점까지 dx, dy, …] 을 0.1 m 단위 정수로. 그림에만 쓴다
 *   tf   원래 도면 좌표로 되돌리는 값 [X, Y, 각(라디안), 1 m 의 도면 길이]. 배선도를 DXF 로 내보낼 때만 쓴다
 */
function clean(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.t)) return null;
  const src = raw.t;
  const limit = Math.min(DRAWING_LIMIT, Math.floor(src.length / DRAWING_STRIDE));
  const x0 = [];
  const x1 = [];
  const y = [];
  const depth = [];
  const mods = [];
  const tiers = [];
  for (let i = 0; i < limit; i++) {
    const o = i * DRAWING_STRIDE;
    const a = Number(src[o]);
    const b = Number(src[o + 1]);
    const len = Number(src[o + 2]);
    const dp = Number(src[o + 3]);
    const m = Math.round(Number(src[o + 4]));
    const tr = Math.round(Number(src[o + 5]));
    if (!(Math.abs(a) <= 1e6) || !(Math.abs(b) <= 1e6) || !(len >= 0.3 && len <= 2000) || !(dp >= 0.3 && dp <= 200) || !(m >= 1 && m <= 100000)) continue;
    x0.push(a);
    x1.push(a + len);
    y.push(b);
    depth.push(dp);
    mods.push(m);
    tiers.push(tr >= 1 && tr <= 20 ? tr : 1);
  }
  if (!x0.length) return null;
  const flat = [];
  for (let i = 0; i < x0.length; i++) flat.push(x0[i], y[i], x1[i], depth[i], mods[i], tiers[i]);
  const given = typeof raw.key === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(raw.key) ? raw.key : '';
  const pos = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  const mod = Array.isArray(raw.mod) ? raw.mod : [];
  return {
    key: given || `d${hashOf(flat)}`,
    name: String(raw.name || '').slice(0, 120),
    rot: Number.isFinite(Number(raw.rot)) ? Number(raw.rot) : 0,
    count: x0.length,
    modules: mods.reduce((a, b) => a + b, 0),
    x0: Float64Array.from(x0),
    x1: Float64Array.from(x1),
    y: Float64Array.from(y),
    depth: Float64Array.from(depth),
    mods: Int32Array.from(mods),
    tiers: Uint8Array.from(tiers),
    mu: pos(mod[0]),
    mv: pos(mod[1]),
    bg: cleanLines(raw.bg),
    tf: Array.isArray(raw.tf) && raw.tf.length === 4 && raw.tf.every((v) => typeof v === 'number' && Number.isFinite(v)) && raw.tf[3] > 0 ? raw.tf.slice() : null,
  };
}

/** 바탕 선: 차분으로 적힌 것을 m 좌표의 점열 [x0, y0, x1, y1, …] 로 푼다 */
function cleanLines(raw) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  let points = 0;
  for (const q of raw) {
    if (!Array.isArray(q) || q.length < 4 || q.length % 2 || points + q.length / 2 > LINE_LIMIT) continue;
    const line = new Float64Array(q.length);
    let x = 0;
    let y = 0;
    for (let i = 0; i < q.length; i += 2) {
      x += Number(q[i]);
      y += Number(q[i + 1]);
      line[i] = x / 10;
      line[i + 1] = y / 10;
    }
    if (!(Math.abs(x) <= 1e8) || !(Math.abs(y) <= 1e8)) continue;
    points += q.length / 2;
    out.push(line);
  }
  return out;
}

/** 도면 배치를 등록하고 그 이름표(key)를 돌려준다. 시나리오는 site.mode = 'drawing', site.drawing = key 로 그 배치를 쓴다. 쓸 수 없는 자료면 '' */
export function registerDrawing(raw) {
  const D = clean(raw);
  if (!D) return '';
  store.delete(D.key);
  store.set(D.key, D);
  while (store.size > KEEP) store.delete(store.keys().next().value);
  return D.key;
}

export function hasDrawing(key) {
  return typeof key === 'string' && key !== '' && store.has(key);
}

export function getDrawing(key) {
  return hasDrawing(key) ? store.get(key) : null;
}

export function forgetDrawings() {
  store.clear();
}

/** 화면에 보여 줄 요약 */
export function drawingInfo(key) {
  const D = getDrawing(key);
  return D ? { key: D.key, name: D.name, rot: D.rot, tables: D.count, modules: D.modules } : null;
}

// ── 줄 ────────────────────────────────────────────────────────────
function rowsOf(D) {
  const n = D.count;
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => D.y[a] - D.y[b] || D.x0[a] - D.x0[b]);
  const tol = Math.max(0.05, 0.2 * median(D.depth));
  const rows = [];
  const rowOf = new Int32Array(n);
  let ref = -Infinity;
  for (const i of idx) {
    if (D.y[i] - ref > tol) {
      rows.push([]);
      ref = D.y[i];
    }
    rowOf[i] = rows.length - 1;
    rows[rows.length - 1].push(i);
  }
  for (const r of rows) r.sort((a, b) => D.x0[a] - D.x0[b]);
  return { rows, rowOf };
}

/** 위아래로 이웃한 줄 사이의 틈과 줄 간격(가운데값) */
function rowSpacing(D, rows) {
  const gaps = [];
  const pitches = [];
  const yOf = rows.map((ids) => D.y[ids[0]]);
  for (let r = 0; r < rows.length; r++) {
    const A = rows[r];
    for (let s = r + 1; s < rows.length && yOf[s] - yOf[r] <= 60; s++) {
      const B = rows[s];
      let a = 0;
      let b = 0;
      let found = 0;
      while (a < A.length && b < B.length) {
        const i = A[a];
        const j = B[b];
        if (Math.min(D.x1[i], D.x1[j]) - Math.max(D.x0[i], D.x0[j]) > 0.5) {
          gaps.push(D.y[j] - D.depth[j] / 2 - (D.y[i] + D.depth[i] / 2));
          pitches.push(D.y[j] - D.y[i]);
          found++;
        }
        if (D.x1[i] < D.x1[j]) a++;
        else b++;
      }
      if (found) break;
    }
  }
  const depth = median(D.depth);
  const gap = Math.max(0, median(gaps));
  return { gap, pitch: pitches.length ? median(pitches) : depth + gap };
}

// ── 구역 ──────────────────────────────────────────────────────────
function zonesOf(D) {
  const n = D.count;
  const par = new Int32Array(n);
  for (let i = 0; i < n; i++) par[i] = i;
  const find = (i) => {
    while (par[i] !== i) {
      par[i] = par[par[i]];
      i = par[i];
    }
    return i;
  };
  const cell = SITE_GAP;
  const half = SITE_GAP / 2;
  const grid = new Map();
  for (let i = 0; i < n; i++) {
    const gx0 = Math.floor((D.x0[i] - half) / cell);
    const gx1 = Math.floor((D.x1[i] + half) / cell);
    const gy0 = Math.floor((D.y[i] - D.depth[i] / 2 - half) / cell);
    const gy1 = Math.floor((D.y[i] + D.depth[i] / 2 + half) / cell);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const key = (gx + 60000) * 200000 + (gy + 60000);
        const list = grid.get(key);
        if (list) list.push(i);
        else grid.set(key, [i]);
      }
    }
  }
  for (const list of grid.values()) {
    for (let a = 0; a < list.length; a++) {
      const i = list[a];
      for (let b = a + 1; b < list.length; b++) {
        const j = list[b];
        const ri = find(i);
        const rj = find(j);
        if (ri === rj) continue;
        const dx = Math.max(0, Math.max(D.x0[i], D.x0[j]) - Math.min(D.x1[i], D.x1[j]));
        const dy = Math.max(0, Math.abs(D.y[i] - D.y[j]) - (D.depth[i] + D.depth[j]) / 2);
        if (dx * dx + dy * dy < SITE_GAP * SITE_GAP) par[ri] = rj;
      }
    }
  }
  const byRoot = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const list = byRoot.get(r);
    if (list) list.push(i);
    else byRoot.set(r, [i]);
  }
  // 큰 구역부터(모듈 수)
  const count = (ids) => ids.reduce((s, i) => s + D.mods[i], 0);
  return Array.from(byRoot.values()).sort((a, b) => count(b) - count(a) || a[0] - b[0]);
}

// ── 둘레 선 ───────────────────────────────────────────────────────
/**
 * 줄마다의 끝점(y 오름차순)을 잇는 꺾은선을 곧게 편다. sign = +1 이면 바깥이 x 가 큰 쪽(동쪽 변), −1 이면 작은 쪽(서쪽 변).
 * 편 선이 구조물 쪽으로 IN_TOL 넘게 파고들거나 바깥으로 OUT_TOL 넘게 벌어지는 자리에는 꼭짓점을 남긴다.
 */
function straighten(pts, sign) {
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    if (j - i < 2) continue;
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    let worst = -1;
    let score = 1;
    for (let k = i + 1; k < j; k++) {
      const f = (pts[k][1] - yi) / (yj - yi || 1);
      const out = sign * (xi + f * (xj - xi) - pts[k][0]); // 양수: 선이 그 줄 끝보다 바깥
      const s = out < 0 ? -out / IN_TOL : out / OUT_TOL;
      if (s > score) {
        score = s;
        worst = k;
      }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([i, worst], [worst, j]);
    }
  }
  return pts.filter((_, k) => keep[k]);
}

function tidyRing(ring) {
  let pts = ring;
  for (let pass = 0; pass < 4; pass++) {
    const out = [];
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[(i + n - 1) % n];
      const b = pts[i];
      const c = pts[(i + 1) % n];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) continue;
      const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      if (Math.abs(cross) < 1e-6 && (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) >= 0) continue;
      out.push(b);
    }
    if (out.length === pts.length || out.length < 3) break;
    pts = out;
  }
  return pts;
}

/** 구역의 둘레 선: 줄마다의 서쪽·동쪽 끝(scanRows 의 L·R)을 m 만큼 띄워 이은 다각형(반시계) */
function ringOf(rows, m) {
  const first = rows[0];
  const last = rows[rows.length - 1];
  const yB = first.lo - m;
  const yT = last.hi + m;
  const box = () => {
    const L = Math.min(...rows.map((r) => r.L)) - m;
    const R = Math.max(...rows.map((r) => r.R)) + m;
    return [
      [L, yB],
      [R, yB],
      [R, yT],
      [L, yT],
    ];
  };
  if (rows.length < 2) return box();
  const left = straighten(rows.map((r) => [r.L - m, r.at]), -1);
  const right = straighten(rows.map((r) => [r.R + m, r.at]), 1);
  const ring = [[left[0][0], yB], [right[0][0], yB], ...right, [right[right.length - 1][0], yT], [left[left.length - 1][0], yT], ...left.slice().reverse()];
  const tidy = tidyRing(ring);
  return tidy.length >= 3 && isSimplePolygon(tidy) && polygonArea(tidy) > 0 ? tidy : box();
}

// ── 구역 하나: 둘레 · 통로 · 구획 ─────────────────────────────────
/**
 * 줄 끝이 한 줄 올라갈 때 옆으로 밀리는 정도(dx/dy). 길이가 같은 위아래 구조물의 서쪽 끝을 견주어 가운데값을 쓴다.
 * 밀림이 고르지 않으면(가운데값 가까이에 60% 가 모이지 않으면) 0 으로 본다.
 */
function skewOf(D, zr, reach) {
  const slopes = [];
  for (let a = 0; a < zr.length; a++) {
    for (const i of zr[a].ids) {
      const len = D.x1[i] - D.x0[i];
      let found = false;
      for (let b = a + 1; b < zr.length && !found; b++) {
        const dy = zr[b].y - zr[a].y;
        if (dy > reach) break;
        if (dy < 0.5 * D.depth[i]) continue; // 격자가 어긋나 겹쳐 놓인 줄
        for (const j of zr[b].ids) {
          if (Math.abs(D.x1[j] - D.x0[j] - len) > 0.05) continue;
          const dx = D.x0[j] - D.x0[i];
          if (Math.abs(dx) > 0.5 * len) continue;
          slopes.push(dx / dy);
          found = true;
          break;
        }
      }
    }
  }
  if (slopes.length < 3) return 0;
  const k = median(slopes);
  let near = 0;
  for (const v of slopes) if (Math.abs(v - k) <= 0.03) near++;
  if (near < 0.6 * slopes.length || Math.abs(k) < 0.004) return 0;
  return Math.max(-1, Math.min(1, k));
}

/**
 * 줄마다: 그 줄 높이에 걸친 구조물(격자가 어긋난 이웃 줄 포함) 사이의 빈 칸(편 좌표)과, 실제 좌표의 양 끝.
 * @returns [{ at: y, lo, hi, L, R, cells: [{ a, b, d }] }]  d = 빈 칸 양옆 구조물의 평면 폭
 */
function scanRows(D, zr, sh, gap) {
  const reachOf = (i) => D.depth[i] / 2 + gap / 2 + 0.5;
  let far = 0;
  for (const R of zr) for (const i of R.ids) far = Math.max(far, reachOf(i));
  return zr.map((R, a) => {
    const bars = [];
    for (let b = a; b >= 0 && R.y - zr[b].y <= far; b--) for (const j of zr[b].ids) if (R.y - zr[b].y <= reachOf(j)) bars.push(j);
    for (let b = a + 1; b < zr.length && zr[b].y - R.y <= far; b++) for (const j of zr[b].ids) if (zr[b].y - R.y <= reachOf(j)) bars.push(j);
    bars.sort((p, q) => D.x0[p] - sh[p] - (D.x0[q] - sh[q]));
    let L = Infinity;
    let Rt = -Infinity;
    let cover = -Infinity;
    let dCover = 0;
    const cells = [];
    for (const j of bars) {
      const u0 = D.x0[j] - sh[j];
      const u1 = D.x1[j] - sh[j];
      if (D.x0[j] < L) L = D.x0[j];
      if (D.x1[j] > Rt) Rt = D.x1[j];
      if (cover > -Infinity && u0 - cover >= AISLE_MIN) cells.push({ a: cover, b: u0, d: Math.max(dCover, D.depth[j]) });
      if (u1 > cover) {
        cover = u1;
        dCover = D.depth[j];
      }
    }
    let lo = Infinity;
    let hi = -Infinity;
    for (const i of R.ids) {
      lo = Math.min(lo, D.y[i] - D.depth[i] / 2);
      hi = Math.max(hi, D.y[i] + D.depth[i] / 2);
    }
    return { at: R.y, lo, hi, L, R: Rt, cells };
  });
}

/**
 * 세로 주사선(편 좌표 u 를 step 마다)마다: 그 선에 걸친 구조물을 남 → 북으로 늘어놓고, 위아래 사이가 min 이상 max 미만으로 빈 칸.
 * @returns [{ at: u, cells: [{ a: 아래 y, b: 위 y }] }]
 */
function scanColumns(D, zr, sh, min, max, step) {
  let uMin = Infinity;
  let uMax = -Infinity;
  for (const R of zr) {
    uMin = Math.min(uMin, D.x0[R.ids[0]] - sh[R.ids[0]]);
    for (const i of R.ids) uMax = Math.max(uMax, D.x1[i] - sh[i]);
  }
  const scans = [];
  for (let u = uMin + step / 2; u < uMax; u += step) {
    const bars = [];
    for (const R of zr) {
      const j = coverAt(D, R.ids, sh, u);
      if (j >= 0) bars.push(j);
    }
    bars.sort((p, q) => D.y[p] - D.depth[p] / 2 - (D.y[q] - D.depth[q] / 2));
    const cells = [];
    let cover = -Infinity;
    for (const j of bars) {
      const lo = D.y[j] - D.depth[j] / 2;
      if (cover > -Infinity && lo - cover >= min && lo - cover < max) cells.push({ a: cover, b: lo, d: 0 });
      cover = Math.max(cover, D.y[j] + D.depth[j] / 2);
    }
    scans.push({ at: u, cells });
  }
  return scans;
}

/** 한 줄(ids: 서 → 동)에서 편 좌표 u 를 덮는 구조물. 없으면 −1 */
function coverAt(D, ids, sh, u) {
  let lo = 0;
  let hi = ids.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (D.x0[ids[mid]] - sh[ids[mid]] <= u) lo = mid + 1;
    else hi = mid;
  }
  // 겹쳐 그려진 구조물이 있을 수 있어 몇 개 앞까지 본다
  for (let k = lo - 1; k >= 0 && k >= lo - 3; k--) if (u <= D.x1[ids[k]] - sh[ids[k]]) return ids[k];
  return -1;
}

/**
 * 이웃한 주사선의 빈 칸을 겹치는 것끼리 이어 사슬로 만든다(칸 하나는 사슬 하나에만 든다).
 * 빈 곳이 갈라지거나 합쳐지는 자리에서는 가장 많이 겹치는 쪽만 이어 가고, 나머지는 거기서 시작하거나 끝난다. 그런 사슬에는
 * head(갈라져 나온 자리) · tail(합쳐져 들어간 자리)을 적는다: { at: 이웃 주사선의 좌표, toward: 그 주사선에서 겹치는 칸의 가운데 }
 */
function chainCells(scans) {
  const chains = [];
  let prev = [];
  let prevAt = 0;
  scans.forEach((S, s) => {
    const cur = S.cells.map((c) => ({ a: c.a, b: c.b, d: c.d, chain: -1 }));
    const pairs = [];
    for (let i = 0, j = 0; i < prev.length && j < cur.length; ) {
      const ov = Math.min(prev[i].b, cur[j].b) - Math.max(prev[i].a, cur[j].a);
      if (ov >= Math.min(1, 0.5 * Math.min(prev[i].b - prev[i].a, cur[j].b - cur[j].a))) pairs.push([ov, i, j]);
      if (prev[i].b < cur[j].b) i++;
      else j++;
    }
    pairs.sort((p, q) => q[0] - p[0]);
    const used = new Uint8Array(prev.length);
    for (const [, i, j] of pairs) {
      if (used[i] || cur[j].chain >= 0) continue;
      used[i] = 1;
      cur[j].chain = prev[i].chain;
    }
    for (const c of cur) {
      if (c.chain < 0) {
        c.chain = chains.length;
        c.fresh = true;
        chains.push([]);
      }
      chains[c.chain].push({ at: S.at, s, a: c.a, b: c.b, d: c.d });
    }
    for (const [, i, j] of pairs) {
      if (!used[i] && !chains[prev[i].chain].tail) chains[prev[i].chain].tail = { at: S.at, toward: (cur[j].a + cur[j].b) / 2 };
      if (cur[j].fresh && !chains[cur[j].chain].head) chains[cur[j].chain].head = { at: prevAt, toward: (prev[i].a + prev[i].b) / 2 };
    }
    prev = cur;
    prevAt = S.at;
  });
  return chains;
}

/**
 * 사슬의 칸들을 꿰는 꺾은선 [[칸 방향 좌표, 주사선 좌표], …].
 * 칸의 가장자리에서 여유를 두고, 될 수 있는 한 주사선에 직각으로 곧게 긋다가 더 못 가는 자리에서만 꺾는다.
 */
function threadCells(cells) {
  const lo = [];
  const hi = [];
  for (const c of cells) {
    const w = c.b - c.a;
    const mg = Math.min(w / 2 - 0.05, Math.max(0.5, 0.3 * w));
    lo.push(c.a + mg);
    hi.push(c.b - mg);
  }
  // 시작 자리: 처음부터 곧게 갈 수 있는 가장 긴 구간의 가운데
  let l = lo[0];
  let h = hi[0];
  for (let k = 1; k < cells.length; k++) {
    const nl = Math.max(l, lo[k]);
    const nh = Math.min(h, hi[k]);
    if (nl > nh) break;
    l = nl;
    h = nh;
  }
  let x = (l + h) / 2;
  const pts = [[x, cells[0].at]];
  for (let i = 0; i < cells.length - 1; ) {
    let sLo = -Infinity;
    let sHi = Infinity;
    let j = i;
    while (j + 1 < cells.length) {
      const dy = cells[j + 1].at - cells[i].at;
      const nl = Math.max(sLo, (lo[j + 1] - x) / dy);
      const nh = Math.min(sHi, (hi[j + 1] - x) / dy);
      if (nl > nh) break;
      sLo = nl;
      sHi = nh;
      j++;
    }
    const slope = sLo > 0 ? sLo : sHi < 0 ? sHi : 0;
    x += slope * (cells[j].at - cells[i].at);
    pts.push([x, cells[j].at]);
    i = j;
  }
  return pts;
}

/** 꺾은선이 주사선 방향으로 간 거리에 견주어 옆으로 흐른 정도 */
const driftOf = (pts) => Math.abs(pts[pts.length - 1][0] - pts[0][0]) / Math.max(1e-9, pts[pts.length - 1][1] - pts[0][1]);

/** (u, y) 에서 위(dir = 1)·아래(−1)로 곧게 가다 처음 만나는 선분 [x1, y1, x2, y2] 의 y. 없으면 null */
function hitUp(segs, u, y, dir) {
  let best = null;
  for (const s of segs) {
    if (Math.abs(s[2] - s[0]) < 1e-9 || u < Math.min(s[0], s[2]) - 1e-9 || u > Math.max(s[0], s[2]) + 1e-9) continue;
    const at = s[1] + ((u - s[0]) / (s[2] - s[0])) * (s[3] - s[1]);
    if ((at - y) * dir > 1e-6 && (best === null || (at - best) * dir < 0)) best = at;
  }
  return best;
}

/** (u, y) 에서 동(dir = 1)·서(−1)로 곧게 가다 처음 만나는 선분의 u. 없으면 null */
function hitAcross(segs, u, y, dir) {
  let best = null;
  for (const s of segs) {
    if (Math.abs(s[3] - s[1]) < 1e-9 || y < Math.min(s[1], s[3]) - 1e-9 || y > Math.max(s[1], s[3]) + 1e-9) continue;
    const at = s[0] + ((y - s[1]) / (s[3] - s[1])) * (s[2] - s[0]);
    if ((at - u) * dir > 1e-6 && (best === null || (at - best) * dir < 0)) best = at;
  }
  return best;
}

const segsOf = (pts, closed) => {
  const out = [];
  for (let i = 0; i + (closed ? 0 : 1) < pts.length; i++) {
    const q = pts[(i + 1) % pts.length];
    out.push([pts[i][0], pts[i][1], q[0], q[1]]);
  }
  return out;
};

/**
 * 구역 하나의 둘레 선 · 케이블이 지나는 길 · 구획을 잡는다.
 * @returns {{ poly, paths: [{ kind: 'v'|'h', pts }], blocks: number[][], skew, y0 }}
 */
function planZone(D, ids, rowOf, sp, m) {
  // 줄(남 → 북), 줄 안은 서 → 동
  const byRow = new Map();
  for (const i of ids) {
    const list = byRow.get(rowOf[i]);
    if (list) list.push(i);
    else byRow.set(rowOf[i], [i]);
  }
  const zr = Array.from(byRow.values(), (list) => ({ y: D.y[list[0]], ids: list.sort((a, b) => D.x0[a] - D.x0[b]) })).sort((a, b) => a.y - b.y);
  const y0 = zr[0].y;
  const k = skewOf(D, zr, Math.max(3 * sp.pitch, 20));
  const sh = sp.shift; // 구조물마다의 밀림: 편 좌표 u = x − sh
  for (const i of ids) sh[i] = k * (D.y[i] - y0);
  const toU = ([x, y]) => [x - k * (y - y0), y];
  const toX = ([u, y]) => [u + k * (y - y0), y];

  const scans = scanRows(D, zr, sh, sp.gap);
  const poly = ringOf(scans, m);
  const ringSegs = segsOf(poly.map(toU), true);

  // 통로(편 좌표에서는 세로)와 동서 도로. 빈 곳이 비스듬히 이어지는 자리(구획의 비스듬한 가장자리)는 두 쪽에서 다 잡히므로,
  // 세로에 가까우면 통로로, 가로에 가까우면 동서 도로로 한 번만 남긴다.
  const vLines = [];
  const vChains = [];
  for (const chain of chainCells(scans)) {
    // 한두 줄에만 걸친 빈 칸(구조물 하나가 빠진 자리 따위)은 통로로 보지 않는다
    if (chain.length < 2 || chain[chain.length - 1].at - chain[0].at < 1.5 * sp.pitch) continue;
    const pts = threadCells(chain);
    if (driftOf(pts) > 1) continue;
    pts.w = median(chain.map((c) => c.b - c.a)); // 빈 폭(가운데값)
    vLines.push(pts);
    vChains.push(chain);
  }
  const depthMax = ids.reduce((v, i) => Math.max(v, D.depth[i]), 0);
  const lenMed = median(ids.map((i) => D.x1[i] - D.x0[i]));
  const step = Math.max(1, Math.min(5, lenMed / 4));
  const hScans = scanColumns(D, zr, sh, sp.hMin, Math.min(SITE_GAP, Math.max(ROAD_MAX, 3 * sp.pitch + depthMax)), step);
  const hLines = [];
  for (const chain of chainCells(hScans)) {
    if (chain[chain.length - 1].at - chain[0].at < ROAD_LEN) continue;
    const pts = threadCells(chain);
    if (driftOf(pts) >= 1) continue;
    const line = pts.map(([y, u]) => [u, y]);
    line.w = Math.max(1, median(chain.map((c) => c.b - c.a)) - Math.max(0, sp.gap)); // 줄 사이의 보통 틈을 뺀 폭
    hLines.push(line);
  }

  // (u, y) 에서 동(dir = 1)·서(−1)로 가다 처음 만나는 구조물의 변. 구조물 안이면 u
  const barAcross = (u, y, dir) => {
    let lo = 0;
    let hi = zr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (zr[mid].y < y - depthMax) lo = mid + 1;
      else hi = mid;
    }
    let best = null;
    for (let b = lo; b < zr.length && zr[b].y <= y + depthMax; b++) {
      for (const j of zr[b].ids) {
        if (Math.abs(D.y[j] - y) >= D.depth[j] / 2 - 0.05) continue;
        const u0 = D.x0[j] - sh[j];
        const u1 = D.x1[j] - sh[j];
        if (dir > 0 ? u1 <= u : u0 >= u) continue;
        const at = dir > 0 ? Math.max(u, u0) : Math.min(u, u1);
        if (best === null || (at - best) * dir < 0) best = at;
      }
    }
    return best;
  };
  // 동서로 가다 처음 만나는 길(둘레·통로). 구조물이 먼저 막으면 그 앞에서 멈춘다
  const reachAcross = (lines, u, y, dir) => {
    const road = hitAcross(lines, u, y, dir);
    const bar = barAcross(u, y, dir);
    if (bar !== null && (road === null || (bar - road) * dir < 0)) return bar;
    return road === null ? u : road;
  };

  // 동서 도로의 끝: 옆 통로나 둘레까지 늘인다
  const lines0 = [...ringSegs, ...vLines.flatMap((pts) => segsOf(pts, false))];
  for (const pts of hLines) {
    const w = reachAcross(lines0, pts[0][0], pts[0][1], -1);
    if (pts[0][0] - w > 0.01) pts.unshift([w, pts[0][1]]);
    const last = pts[pts.length - 1];
    const e = reachAcross(lines0, last[0], last[1], 1);
    if (e - last[0] > 0.01) pts.push([e, last[1]]);
  }
  // 통로의 끝: 둘레나 동서 도로가 먼저 나오면 거기까지 늘이고, 다른 줄에 막히면 바로 다음 줄 사이 틈에서 옆으로 잇는다
  const hSegs = hLines.flatMap((pts) => segsOf(pts, false));
  const barEdge = (u, s, dir) => {
    for (let b = s + dir; b >= 0 && b < zr.length; b += dir) {
      const j = coverAt(D, zr[b].ids, sh, u);
      if (j >= 0) return D.y[j] - (dir * D.depth[j]) / 2;
    }
    return null;
  };
  const joins = [];
  vLines.forEach((pts, c) => {
    const chain = vChains[c];
    for (const dir of [-1, 1]) {
      const end = dir < 0 ? pts[0] : pts[pts.length - 1];
      const cell = dir < 0 ? chain[0] : chain[chain.length - 1];
      const fork = dir < 0 ? chain.head : chain.tail;
      let to = null;
      if (fork) {
        // 빈 곳이 갈라지거나 합쳐지는 자리: 곧게 늘이면 이어 가는 통로와 나란히 겹치므로, 그 통로 쪽으로 꺾어 붙인다
        to = (end[1] + fork.at) / 2;
        joins.push([end[0], to, fork.toward < end[0] ? -1 : 1]);
      } else {
        const open = hitUp([...ringSegs, ...hSegs], end[0], end[1], dir);
        const blocked = barEdge(end[0], cell.s, dir);
        if (open !== null && (blocked === null || (open - blocked) * dir <= 0)) to = open;
        else if (blocked !== null) {
          const edge = end[1] + (dir * cell.d) / 2; // 통로 양옆 구조물의 변
          const room = (blocked - edge) * dir;
          if (room > 0.2) {
            to = edge + dir * Math.min(sp.gap / 2, room / 2);
            joins.push([end[0], to, 0]);
          }
        }
      }
      if (to === null) continue;
      if (dir < 0) pts.unshift([end[0], to]);
      else pts.push([end[0], to]);
    }
  });
  // 이음 선: 같은 틈에 놓인 것은 하나로 합친다
  const lines1 = [...ringSegs, ...vLines.flatMap((pts) => segsOf(pts, false))];
  const spans = joins
    .map(([u, y, side]) => ({ y, a: side > 0 ? u : reachAcross(lines1, u, y, -1), b: side < 0 ? u : reachAcross(lines1, u, y, 1) }))
    .filter((q) => q.b - q.a > 0.5)
    .sort((p, q) => p.y - q.y || p.a - q.a);
  const merged = [];
  for (const q of spans) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.y - q.y) < 0.05 && q.a <= last.b + 1e-6) last.b = Math.max(last.b, q.b);
    else merged.push({ ...q });
  }

  // w: 빈 폭(m). 이음 선은 줄 사이 틈을 지나므로 폭을 좁게(1 m) 본다
  let paths = [
    ...vLines.map((pts) => ({ kind: 'v', w: pts.w, pts: pts.map(toX) })),
    ...hLines.map((pts) => ({ kind: 'h', w: pts.w, pts: pts.map(toX) })),
    ...merged.map((q) => ({ kind: 'h', w: 1, pts: [toX([q.a, q.y]), toX([q.b, q.y])] })),
  ];
  paths = reachable(poly, paths);
  return { poly, paths, blocks: blocksOf(D, zr, sh, sp.hMin), skew: k, y0 };
}

/** 둘레 선에(직접이든 다른 길을 거쳐서든) 닿는 길만 남긴다. 닿지 않는 길에 기기를 두면 케이블이 나갈 수 없다. */
function reachable(poly, paths) {
  const groups = [segsOf(poly, true), ...paths.map((q) => segsOf(q.pts, false))];
  const boxes = groups.map((g) => {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const s of g) {
      b[0] = Math.min(b[0], s[0], s[2]);
      b[1] = Math.min(b[1], s[1], s[3]);
      b[2] = Math.max(b[2], s[0], s[2]);
      b[3] = Math.max(b[3], s[1], s[3]);
    }
    return b;
  });
  const touch = (a, b) => {
    const A = boxes[a];
    const B = boxes[b];
    if (A[0] > B[2] + 0.01 || B[0] > A[2] + 0.01 || A[1] > B[3] + 0.01 || B[1] > A[3] + 0.01) return false;
    for (const s of groups[a]) for (const t of groups[b]) if (segmentsMeet(s[0], s[1], s[2], s[3], t[0], t[1], t[2], t[3])) return true;
    return false;
  };
  const seen = new Uint8Array(groups.length);
  seen[0] = 1;
  const queue = [0];
  while (queue.length) {
    const a = queue.pop();
    for (let b = 1; b < groups.length; b++) {
      if (!seen[b] && touch(a, b)) {
        seen[b] = 1;
        queue.push(b);
      }
    }
  }
  return paths.filter((_, i) => seen[i + 1]);
}

/**
 * 구획: 한 줄에서 통로 없이 이어진 구조물(줄 조각)을, 위아래로 맞닿아 있고(사이가 도로만큼 넓지 않고)
 * 편 좌표에서 절반 넘게 겹치는 것끼리 묶는다. 돌려주는 것은 구획마다의 구조물 번호 목록(남서쪽 구획부터).
 */
function blocksOf(D, zr, sh, hMin) {
  const segs = [];
  zr.forEach((R, a) => {
    let cur = null;
    for (const i of R.ids) {
      const u0 = D.x0[i] - sh[i];
      const u1 = D.x1[i] - sh[i];
      const lo = D.y[i] - D.depth[i] / 2;
      const hi = D.y[i] + D.depth[i] / 2;
      if (cur && u0 - cur.u1 < AISLE_MIN) {
        cur.ids.push(i);
        cur.u1 = Math.max(cur.u1, u1);
        cur.lo = Math.min(cur.lo, lo);
        cur.hi = Math.max(cur.hi, hi);
      } else {
        cur = { a, ids: [i], u0, u1, lo, hi };
        segs.push(cur);
      }
    }
  });
  const par = segs.map((_, i) => i);
  const find = (i) => {
    while (par[i] !== i) {
      par[i] = par[par[i]];
      i = par[i];
    }
    return i;
  };
  // 줄 번호 → 그 줄의 조각들
  const first = new Int32Array(zr.length + 1);
  for (const s of segs) first[s.a + 1]++;
  for (let a = 0; a < zr.length; a++) first[a + 1] += first[a];
  for (let i = 0; i < segs.length; i++) {
    const S = segs[i];
    for (let a = S.a + 1; a < zr.length; a++) {
      let far = true;
      for (let j = first[a]; j < first[a + 1]; j++) {
        const T = segs[j];
        const gapV = T.lo - S.hi;
        if (gapV < hMin) far = false;
        if (gapV < -0.01 || gapV >= hMin) continue;
        const ov = Math.min(S.u1, T.u1) - Math.max(S.u0, T.u0);
        if (ov >= 0.5 * Math.max(S.u1 - S.u0, T.u1 - T.u0)) par[find(i)] = find(j);
      }
      if (far) break;
    }
  }
  const groups = new Map();
  segs.forEach((S, i) => {
    const r = find(i);
    const g = groups.get(r);
    if (g) {
      g.ids.push(...S.ids);
      g.u = Math.min(g.u, S.u0);
    } else groups.set(r, { ids: S.ids.slice(), y: S.lo, u: S.u0 });
  });
  return Array.from(groups.values())
    .sort((p, q) => p.y - q.y || p.u - q.u)
    .map((g) => g.ids);
}

/** 꺾은 선의 길이 */
function lineLength(pts) {
  let sum = 0;
  for (let i = 1; i < pts.length; i++) sum += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return sum;
}
const ringLength = (ring) => ring.reduce((sum, p, i) => sum + Math.hypot(ring[(i + 1) % ring.length][0] - p[0], ring[(i + 1) % ring.length][1] - p[1]), 0);

/** 두 둘레 선 사이의 가장 가까운 두 점 */
function closestPoints(A, B) {
  let best = { d: Infinity, a: A[0], b: B[0] };
  const scan = (P, Q, flip) => {
    for (const v of P) {
      for (let i = 0; i < Q.length; i++) {
        const q0 = Q[i];
        const q1 = Q[(i + 1) % Q.length];
        const dx = q1[0] - q0[0];
        const dy = q1[1] - q0[1];
        const l2 = dx * dx + dy * dy;
        let t = l2 > 0 ? ((v[0] - q0[0]) * dx + (v[1] - q0[1]) * dy) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const w = [q0[0] + t * dx, q0[1] + t * dy];
        const d = Math.hypot(v[0] - w[0], v[1] - w[1]);
        if (d < best.d) best = flip ? { d, a: w, b: v } : { d, a: v, b: w };
      }
    }
  };
  scan(A, B, false);
  scan(B, A, true);
  return best;
}

/** 구역끼리 잇는 선: 가까운 구역부터 하나씩 이어 모두 닿게 한다(구역 수 − 1 개) */
function linksOf(rings) {
  const n = rings.length;
  if (n < 2) return [];
  const boxes = rings.map((r) => bboxOf(r));
  const gap = (a, b) => {
    const dx = Math.max(0, Math.max(boxes[a].minX, boxes[b].minX) - Math.min(boxes[a].maxX, boxes[b].maxX));
    const dy = Math.max(0, Math.max(boxes[a].minY, boxes[b].minY) - Math.min(boxes[a].maxY, boxes[b].maxY));
    return Math.hypot(dx, dy);
  };
  const inTree = new Uint8Array(n);
  const dist = new Float64Array(n).fill(Infinity);
  const from = new Int32Array(n).fill(-1);
  inTree[0] = 1;
  for (let j = 1; j < n; j++) {
    dist[j] = gap(0, j);
    from[j] = 0;
  }
  const links = [];
  for (let k = 1; k < n; k++) {
    let pick = -1;
    for (let j = 0; j < n; j++) if (!inTree[j] && (pick < 0 || dist[j] < dist[pick])) pick = j;
    inTree[pick] = 1;
    const c = closestPoints(rings[from[pick]], rings[pick]);
    links.push([c.a[0], c.a[1], c.b[0], c.b[1]]);
    for (let j = 0; j < n; j++) {
      if (inTree[j]) continue;
      const d = gap(pick, j);
      if (d < dist[j]) {
        dist[j] = d;
        from[j] = pick;
      }
    }
  }
  return links;
}

// ── 배치 ──────────────────────────────────────────────────────────
/**
 * 도면 배치로 layout 을 만든다(buildLayout 과 같은 모양에 도면 배치에만 있는 것을 더한다).
 *   routes  도로망을 만드는 데 쓴다 { rings: 구역마다의 둘레 선, paths: [{ kind: 'v'|'h', pts }], links: 구역끼리 잇는 선 [x1, y1, x2, y2] }
 *   more    둘째 구역부터의 둘레 선(첫 구역의 것은 poly)
 *   roadSegs 화면에 그릴 길 [x1, y1, x2, y2, 빈 폭]
 *   zones   구역마다 { blocks: 구획마다의 구조물 번호 목록, strings, skew, y0 }
 *   rowIds  줄마다의 구조물 번호(서 → 동)
 *   drawing 요약 { key, name, rot, tables, modules, strings, spare, rows, zones, blocks, pitch, rowGap, arrayM2, skew, bg, tf }
 *           spare = 스트링에 넣지 못한 모듈 수, skew = 행과 통로가 직각에서 어긋난 각(°, 가장 큰 구역)
 * 구조물에는 n(스트링 수) · d(평면 폭) · m(모듈 수) · sx(편 좌표로 갈 때 빼는 밀림) · band(구획) · block(구역) 을 적는다.
 * @param d tableDims(p)
 * @param D getDrawing(key)
 */
export function buildDrawingLayout(p, d, D) {
  const L = p.layout;
  const n = D.count;
  const m = Math.max(1, Number(L.setback) || 0);
  const mps = Math.max(1, Math.round(p.table.modulesPerString));
  const { rows, rowOf } = rowsOf(D);
  const { gap, pitch } = rowSpacing(D, rows);
  const depthMed = median(D.depth);
  const lenMed = median(Array.from(D.x1, (v, i) => v - D.x0[i]));
  const sp = { gap, pitch, hMin: Math.max(1.6 * gap, gap + 2), shift: new Float64Array(n) };

  const tables = new Array(n);
  rows.forEach((ids, r) => ids.forEach((i, c) => (tables[i] = { x0: D.x0[i], x1: D.x1[i], y: D.y[i], band: 0, col: c, row: r, block: 0, n: 0, d: D.depth[i], m: D.mods[i], sx: 0 })));

  const zones = [];
  const rings = [];
  const paths = [];
  const stray = [];
  let blocks = 0;
  let strings = 0;
  zonesOf(D).forEach((ids, zi) => {
    const Z = planZone(D, ids, rowOf, sp, m);
    // 스트링: 구획마다 남쪽 줄부터 지그재그로 구조물을 지나며 모듈을 mps 장씩 끊는다. 구획 끝에서 남은 모듈은 다음 구획으로 이어 세므로
    // 구역마다 남는 모듈은 스트링 하나에 못 미치고, 도면에 없는 모듈을 세는 일도 없다
    let cum = 0;
    let zoneStrings = 0;
    for (const block of Z.blocks) {
      block.sort((a, b) => rowOf[a] - rowOf[b] || D.x0[a] - D.x0[b]);
      const order = [];
      for (let s = 0, flip = false; s < block.length; flip = !flip) {
        let e = s;
        while (e < block.length && rowOf[block[e]] === rowOf[block[s]]) e++;
        const run = block.slice(s, e);
        order.push(...(flip ? run.reverse() : run));
        s = e;
      }
      for (const i of order) {
        cum += D.mods[i];
        const upto = Math.floor(cum / mps + 1e-9);
        tables[i].n = upto - zoneStrings;
        tables[i].band = blocks;
        tables[i].block = zi;
        tables[i].sx = sp.shift[i];
        zoneStrings = upto;
      }
      blocks++;
    }
    // 스트링을 하나도 못 채우는 구역(따로 떨어진 모듈 몇 장: 범례나 상세도일 때가 많다)에는 둘레와 길을 두지 않는다
    if (zoneStrings > 0 || (zi === 0 && !rings.length)) {
      rings.push(Z.poly);
      paths.push(...Z.paths);
    } else stray.push(Z.poly);
    zones.push({ blocks: Z.blocks, strings: zoneStrings, skew: Z.skew, y0: Z.y0 });
    strings += zoneStrings;
  });
  if (!rings.length) rings.push(stray[0]);

  const all = bboxOf(rings.flat());
  // 스트링 하나가 구조물 위에서 차지하는 길이(리턴 케이블 산정용): 구조물의 단을 스트링 수로 나눈 만큼 접혀 올라간다고 본다
  let spanSum = 0;
  for (let i = 0; i < n; i++) {
    const T = tables[i];
    if (!T.n) continue;
    const len = T.x1 - T.x0;
    const mu = D.mu > 0 ? D.mu : len / Math.max(1, T.m / D.tiers[i]);
    spanSum += T.n * Math.min(len, (mps * mu) / Math.max(1, Math.round(D.tiers[i] / T.n)));
  }
  let arrayM2 = 0;
  for (let i = 0; i < n; i++) arrayM2 += (D.x1[i] - D.x0[i]) * Math.max(pitch, D.depth[i]);
  const tilt = (L.tilt * Math.PI) / 180;
  const dims = {
    ...d,
    tableLen: lenMed,
    tableDepth: depthMed,
    stringSpan: strings ? spanSum / strings : Math.min(lenMed, d.stringSpan),
    gcr: pitch > 0 ? depthMed / Math.max(0.2, Math.cos(tilt)) / pitch : d.gcr,
  };
  const links = linksOf(rings);
  return {
    poly: rings[0],
    holes: [],
    more: rings.slice(1),
    bbox: all,
    area: rings.reduce((sum, r) => sum + Math.abs(polygonArea(r)), 0),
    perim: rings.reduce((sum, r) => sum + ringLength(r), 0),
    dims,
    tables,
    roadsV: [],
    roadsH: [],
    routes: { rings, paths, links },
    links,
    roadSegs: paths.flatMap((q) => segsOf(q.pts, false).map((g) => [g[0], g[1], g[2], g[3], q.w])),
    // 길의 길이: 빈 폭이 ROAD_WIDE 이상이면 도로, 아니면 구조물 사이 통로
    roadLen: paths.reduce((sum, q) => sum + (q.w >= ROAD_WIDE ? lineLength(q.pts) : 0), 0),
    aisleLen: paths.reduce((sum, q) => sum + (q.w >= ROAD_WIDE ? 0 : lineLength(q.pts)), 0),
    zones,
    rowIds: rows,
    nBands: 1,
    nBlocks: 1,
    targetTables: Math.max(1, Math.round((L.dcMWp * 1000) / d.tableKwp)),
    fitTables: strings / Math.max(1, p.table.stringsPerTable),
    strings,
    drawing: {
      key: D.key,
      name: D.name,
      rot: D.rot,
      tables: n,
      modules: D.modules,
      strings,
      spare: D.modules - strings * mps,
      rows: rows.length,
      zones: rings.length,
      blocks,
      pitch,
      rowGap: gap,
      arrayM2,
      skew: (Math.atan(zones[0].skew) * 180) / Math.PI,
      bg: D.bg, // 바탕에 깔 도면의 선(그림에만 쓴다)
      tf: D.tf, // 원래 도면 좌표로 되돌리는 값(DXF 로 내보낼 때만 쓴다)
    },
  };
}
