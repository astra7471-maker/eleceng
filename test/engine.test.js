import test from 'node:test';
import assert from 'node:assert/strict';

import { polygonArea, pointInPolygon, scanX, scanY, rectInside, distToBoundary, isSimplePolygon } from '../src/engine/geometry.js';
import { RoadNet } from '../src/engine/network.js';
import { buildLayout, tableDims } from '../src/engine/layout.js';
import { buildGroups } from '../src/engine/grouping.js';
import { buildAnchors, placeStations, sizeLimits } from '../src/engine/stations.js';
import { designFeeders, routeCost, totalCost } from '../src/engine/mv.js';
import {
  CABLE_FAMILIES,
  circuitPerformance,
  groupFactor,
  lossValuePerW,
  metalKgPerM,
  mvClassOf,
  mvFamilyFor,
  mvName,
  parallelFactor,
  shortCircuitMinSize,
  sizeCircuit,
  trenchBanks,
  unitPrice,
} from '../src/engine/cables.js';
import { DEFAULT_PARAMS, SITE_PRESETS, clone, migrateParams, normalizeParams, setMvVoltage, setPath } from '../src/engine/defaults.js';
import { evaluate, summarize } from '../src/engine/evaluate.js';
import { runSweep } from '../src/engine/sweep.js';
import { OBJECTIVES, optimizeDesign, recost, sensitivity } from '../src/engine/optimize.js';
import { rectTouchesPolygon } from '../src/engine/geometry.js';

const near = (a, b, rel = 1e-9, abs = 1e-9) => Math.abs(a - b) <= Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b)));
const withSet = (kv) => {
  const p = clone(DEFAULT_PARAMS);
  for (const [k, v] of Object.entries(kv)) setPath(p, k, v);
  return p;
};

// ── 기하 ──────────────────────────────────────────────────────────
test('기하: 면적·내부 판정·주사선', () => {
  const sq = [[0, 0], [10, 0], [10, 5], [0, 5]];
  assert.equal(polygonArea(sq), 50);
  assert.equal(polygonArea(sq.slice().reverse()), -50);
  assert.ok(pointInPolygon(5, 2, sq));
  assert.ok(!pointInPolygon(11, 2, sq));
  assert.deepEqual(scanX(sq, 2).map((c) => c.v), [0, 10]);
  assert.deepEqual(scanY(sq, 3).map((c) => c.v), [0, 5]);
  assert.ok(near(distToBoundary(5, 2, sq), 2));
  const L = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]];
  assert.equal(polygonArea(L), 64);
  assert.equal(scanX(L, 7).length, 2);
  assert.ok(rectInside(L, 1, 1, 3, 9, 0.5));
  assert.ok(!rectInside(L, 1, 1, 6, 9, 0)); // 오목한 모서리를 넘어감
  assert.ok(!rectInside(L, 0.2, 1, 3, 9, 0.5)); // 경계 이격 부족
  assert.ok(isSimplePolygon(L));
  assert.ok(!isSimplePolygon([[0, 0], [10, 10], [10, 0], [0, 10]]));
});

// ── 도로망 ────────────────────────────────────────────────────────
function gridNet(nx, ny, step) {
  const net = new RoadNet();
  const vs = [];
  for (let i = 0; i <= nx; i++) vs.push(net.addLine(i * step, 0, i * step, ny * step, 'v'));
  for (let j = 0; j <= ny; j++) {
    const h = net.addLine(0, j * step, nx * step, j * step, 'h');
    for (let i = 0; i <= nx; i++) {
      const id = net.attach(vs[i], j * step);
      net.attach(h, i * step, id);
    }
  }
  return net;
}

test('도로망: 격자에서 최단거리는 맨해튼 거리', () => {
  const net = gridNet(4, 3, 100);
  const a = net.attach(0, 0); // (0,0)
  const b = net.nearest(400, 300, ['v', 'h']);
  const bn = net.attach(b.li, b.t);
  const { dist, prev } = net.dijkstra(a);
  assert.ok(near(dist[bn], 700));
  const path = net.pathTo(prev, bn);
  assert.equal(path[0], bn);
  assert.equal(path[path.length - 1], a);
  // 간선 중간 지점
  const mid = net.nearest(150, 100, ['h']);
  assert.ok(near(mid.d, 0));
  const viaLine = net.distAt(dist, mid.li, mid.t);
  const mn = net.attach(mid.li, mid.t);
  const d2 = net.dijkstra(a).dist[mn];
  assert.ok(near(viaLine.d, 250));
  assert.ok(near(d2, 250));
});

test('도로망: Dijkstra 가 Floyd–Warshall 과 일치', () => {
  let seed = 7;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const net = new RoadNet();
  const ids = [];
  for (let i = 0; i < 14; i++) ids.push(net.addNode(rnd() * 100, rnd() * 100));
  const W = ids.map(() => ids.map(() => Infinity));
  for (let i = 0; i < ids.length; i++) W[i][i] = 0;
  for (let k = 0; k < 30; k++) {
    const a = Math.floor(rnd() * ids.length);
    const b = Math.floor(rnd() * ids.length);
    if (a === b) continue;
    net.addLine(net.nx[a], net.ny[a], net.nx[b], net.ny[b], 'x', a, b);
    const w = Math.hypot(net.nx[a] - net.nx[b], net.ny[a] - net.ny[b]);
    W[a][b] = Math.min(W[a][b], w);
    W[b][a] = Math.min(W[b][a], w);
  }
  for (let k = 0; k < ids.length; k++)
    for (let i = 0; i < ids.length; i++)
      for (let j = 0; j < ids.length; j++) if (W[i][k] + W[k][j] < W[i][j]) W[i][j] = W[i][k] + W[k][j];
  for (let s = 0; s < ids.length; s++) {
    const { dist } = net.dijkstra(s);
    for (let t = 0; t < ids.length; t++) {
      if (W[s][t] === Infinity) assert.equal(dist[t], Infinity);
      else assert.ok(near(dist[t], W[s][t], 1e-9, 1e-6), `s=${s} t=${t}`);
    }
  }
});

// ── 배치 ──────────────────────────────────────────────────────────
test('배치: 자동 직사각형은 목표 용량에 맞고 구조물이 겹치지 않는다', () => {
  const p = normalizeParams(DEFAULT_PARAMS);
  const L = buildLayout(p);
  const d = tableDims(p);
  assert.ok(near(d.tableLen, 26 * 1.134 + 25 * 0.02, 1e-9));
  assert.ok(near(d.stringKwp, 16.12, 1e-9));
  assert.equal(L.tables.length, L.targetTables);
  assert.ok(Math.abs((L.tables.length * d.tableKwp) / 1000 - 100) < 0.05);
  const bb = L.bbox;
  const seen = new Set();
  for (const t of L.tables) {
    assert.ok(t.x0 >= bb.minX + p.layout.setback - 1e-6 && t.x1 <= bb.maxX - p.layout.setback + 1e-6);
    assert.ok(t.y - d.tableDepth / 2 >= bb.minY + p.layout.setback - 1e-6);
    assert.ok(t.y + d.tableDepth / 2 <= bb.maxY - p.layout.setback + 1e-6);
    const key = `${t.band}|${t.col}|${t.row}`;
    assert.ok(!seen.has(key));
    seen.add(key);
  }
  // 도로는 구조물과 겹치지 않는다
  for (const x of L.roadsV) for (const t of L.tables) assert.ok(x <= t.x0 - 1 || x >= t.x1 + 1);
  for (const y of L.roadsH) for (const t of L.tables) assert.ok(Math.abs(y - t.y) >= d.tableDepth / 2 + 1);
  // 밀도가 현실적인 범위인지 (국내 고정식 대략 0.8~1.3 MWp/ha)
  const density = (L.tables.length * d.tableKwp) / 1000 / (L.area / 1e4);
  assert.ok(density > 0.8 && density < 1.4, `density ${density}`);
});

test('배치: 사용자 부지에서는 구조물이 경계 안쪽 이격을 지킨다', () => {
  for (const key of Object.keys(SITE_PRESETS)) {
    const p = normalizeParams(withSet({ 'site.mode': 'polygon', 'site.polygon': SITE_PRESETS[key].polygon }));
    const L = buildLayout(p);
    const d = L.dims;
    assert.ok(L.tables.length > 0, key);
    for (const t of L.tables) {
      for (const [x, y] of [[t.x0, t.y - d.tableDepth / 2], [t.x1, t.y - d.tableDepth / 2], [t.x0, t.y + d.tableDepth / 2], [t.x1, t.y + d.tableDepth / 2]]) {
        assert.ok(pointInPolygon(x, y, L.poly), `${key} 밖`);
        assert.ok(distToBoundary(x, y, L.poly) >= p.layout.setback - 1e-6, `${key} 이격`);
      }
    }
    assert.ok(L.tables.length <= L.targetTables);
    const mwp = (L.fitTables * d.tableKwp) / 1000;
    assert.ok(mwp > 100 && mwp < 118, `${key} 예시 부지 용량 ${mwp.toFixed(1)} MWp`);
  }
});

// ── 묶음 ──────────────────────────────────────────────────────────
test('묶음: 모든 스트링이 정확히 한 번씩, 고르게 배정된다', () => {
  for (const kv of [{}, { 'inverter.ratedKw': 125, 'inverter.maxKva': 137 }, { 'inverter.type': 'central', 'inverter.combinerStrings': 21 }, { 'table.stringsPerTable': 3, 'table.tiers': 3 }]) {
    const p = normalizeParams(withSet(kv));
    const L = buildLayout(p);
    const G = buildGroups(p, L);
    const per = new Int32Array(L.tables.length);
    let total = 0;
    let lo = Infinity;
    let hi = 0;
    for (const g of G.groups) {
      let n = 0;
      for (const m of g.tables) {
        per[m.t] += m.n;
        n += m.n;
      }
      assert.equal(n, g.strings);
      total += n;
      lo = Math.min(lo, n);
      hi = Math.max(hi, n);
    }
    assert.equal(total, L.tables.length * p.table.stringsPerTable);
    for (const v of per) assert.equal(v, p.table.stringsPerTable);
    assert.ok(hi - lo <= 1, `묶음 크기 ${lo}~${hi}`);
    assert.ok(hi <= G.K);
    for (let t = 0; t < L.tables.length; t++) assert.ok(G.tableGroup[t] >= 0);
  }
});

test('묶음: 한 묶음은 공간적으로 뭉쳐 있다', () => {
  const p = normalizeParams(DEFAULT_PARAMS);
  const L = buildLayout(p);
  const G = buildGroups(p, L);
  let worst = 0;
  for (const g of G.groups) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const m of g.tables) {
      const T = L.tables[m.t];
      minX = Math.min(minX, T.x0);
      maxX = Math.max(maxX, T.x1);
      minY = Math.min(minY, T.y);
      maxY = Math.max(maxY, T.y);
    }
    worst = Math.max(worst, maxX - minX + (maxY - minY));
  }
  // 11 테이블 묶음이 한 줄로 늘어서면 330 m. 뭉치면 가로+세로가 그보다 훨씬 작아야 한다.
  assert.ok(worst < 260, `가장 퍼진 묶음의 가로+세로 ${worst.toFixed(0)} m`);
});

// ── 수배전반 군집 ─────────────────────────────────────────────────
test('수배전반: 용량이 고르고, 위치·배정이 초기 분할보다 나빠지지 않는다', () => {
  const p = normalizeParams(withSet({ 'station.count': 17, 'station.balanceTol': 0 }));
  const L = buildLayout(p);
  const G = buildGroups(p, L);
  const A = buildAnchors(p, L, G);
  const S = placeStations(p, A);
  const n = A.devices.length;
  assert.equal(S.N, 17);
  const size = new Int32Array(S.N);
  for (let i = 0; i < n; i++) size[S.assign[i]]++;
  for (const v of size) assert.ok(v >= Math.floor(n / 17) && v <= Math.ceil(n / 17));
  const candSet = new Set(A.cand);
  for (const node of S.loc) assert.ok(candSet.has(node));
  const cost = (assign, locIndex) => {
    let c = 0;
    for (let i = 0; i < n; i++) c += A.D[i][locIndex[assign[i]]] * A.devices[i].strings;
    return c;
  };
  // 초기 분할(순서대로 끊기) + 각 군집의 최적 위치
  const init = new Int32Array(n);
  for (let i = 0; i < n; i++) init[i] = Math.min(S.N - 1, Math.floor((i * S.N) / n));
  const initLoc = new Int32Array(S.N);
  for (let s = 0; s < S.N; s++) {
    let best = -1;
    let bc = Infinity;
    for (let c = 0; c < A.cand.length; c++) {
      let sum = 0;
      for (let i = 0; i < n; i++) if (init[i] === s) sum += A.D[i][c] * A.devices[i].strings;
      if (sum < bc) {
        bc = sum;
        best = c;
      }
    }
    initLoc[s] = best;
  }
  const before = cost(init, initLoc);
  const after = cost(S.assign, S.locIndex);
  assert.ok(after <= before + 1e-6);
  // 지역 최적: 어떤 두 기기를 맞바꿔도 더 좋아지지 않는다
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++) {
      const sa = S.assign[a];
      const sb = S.assign[b];
      if (sa === sb) continue;
      const cur = A.D[a][S.locIndex[sa]] * A.devices[a].strings + A.D[b][S.locIndex[sb]] * A.devices[b].strings;
      const alt = A.D[a][S.locIndex[sb]] * A.devices[a].strings + A.D[b][S.locIndex[sa]] * A.devices[b].strings;
      assert.ok(alt >= cur - 1e-3, `맞바꾸면 더 좋음: ${a}↔${b}`);
    }
});

test('수배전반: 용량 편차 허용 범위를 지키고, 허용 폭이 넓을수록 거리 비용이 줄어든다', () => {
  assert.deepEqual(sizeLimits(282, 20, 0), { cap: 15, minSize: 14 });
  assert.deepEqual(sizeLimits(282, 20, 0.1), { cap: 15, minSize: 13 });
  assert.deepEqual(sizeLimits(282, 20, 0.2), { cap: 16, minSize: 12 });
  assert.deepEqual(sizeLimits(280, 20, 0), { cap: 14, minSize: 14 });
  assert.deepEqual(sizeLimits(5, 5, 0.5), { cap: 1, minSize: 1 });
  const p0 = normalizeParams(DEFAULT_PARAMS);
  const L = buildLayout(p0);
  const G = buildGroups(p0, L);
  const A = buildAnchors(p0, L, G);
  const n = A.devices.length;
  let prev = Infinity;
  for (const tol of [0, 10, 25]) {
    const p = normalizeParams(withSet({ 'station.count': 20, 'station.balanceTol': tol }));
    const S = placeStations(p, A, 300);
    const { cap, minSize } = sizeLimits(n, 20, tol / 100);
    const size = new Int32Array(S.N);
    for (let i = 0; i < n; i++) size[S.assign[i]]++;
    for (const v of size) assert.ok(v >= minSize && v <= cap, `tol ${tol}: 크기 ${v} (허용 ${minSize}~${cap})`);
    assert.equal(size.reduce((a, b) => a + b, 0), n);
    assert.ok(S.cost <= prev * 1.02, `tol ${tol}: 비용 ${S.cost} > 이전 ${prev}`);
    prev = S.cost;
  }
});

// ── 22.9kV 피더 ──────────────────────────────────────────────────
function mvCase(pts, depot) {
  const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
  return { d0: pts.map((q) => dist(q, depot)), d: pts.map((a) => pts.map((b) => dist(a, b))) };
}

test('피더: 일렬로 놓인 수배전반은 한 줄로 이어진다', () => {
  const pts = [[100, 0], [200, 0], [300, 0], [400, 0]];
  const { d0, d } = mvCase(pts, [0, 0]);
  const load = [5, 5, 5, 5];
  const chain = designFeeders({ d0, d, load, cap: 100, topology: 'chain' });
  assert.deepEqual(chain, [[0, 1, 2, 3]]);
  assert.equal(totalCost(chain, d0, d, false), 400);
  const radial = designFeeders({ d0, d, load, cap: 100, topology: 'radial' });
  assert.equal(totalCost(radial, d0, d, false), 1000);
  const loop = designFeeders({ d0, d, load, cap: 100, topology: 'loop' });
  assert.equal(loop.length, 1);
  assert.equal(totalCost(loop, d0, d, true), 800);
  // 용량 한도 10 → 두 개씩
  const capped = designFeeders({ d0, d, load, cap: 10, topology: 'chain' });
  assert.equal(capped.length, 2);
  for (const r of capped) assert.ok(r.reduce((s, i) => s + load[i], 0) <= 10);
  assert.equal(totalCost(capped, d0, d, false), 100 + 100 + 300 + 100); // [0,1] 과 [2,3]
});

test('피더: 무작위 배치에서 분할이 유효하고 방사형보다 짧다', () => {
  let seed = 11;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let trial = 0; trial < 20; trial++) {
    const n = 5 + Math.floor(rnd() * 30);
    const pts = Array.from({ length: n }, () => [rnd() * 1500, rnd() * 900]);
    const { d0, d } = mvCase(pts, [750, 0]);
    const load = pts.map(() => 3 + rnd() * 3);
    const cap = 15;
    for (const topology of ['chain', 'loop']) {
      const routes = designFeeders({ d0, d, load, cap, topology });
      const seen = new Set();
      for (const r of routes) {
        assert.ok(r.length > 0);
        assert.ok(r.reduce((s, i) => s + load[i], 0) <= cap + 1e-9);
        for (const i of r) {
          assert.ok(!seen.has(i));
          seen.add(i);
        }
      }
      assert.equal(seen.size, n);
      const closed = topology === 'loop';
      const radial = pts.map((_, i) => [i]);
      assert.ok(totalCost(routes, d0, d, closed) <= totalCost(radial, d0, d, closed) + 1e-6);
      // 열린 피더는 변전소에 가까운 끝에서 시작한다
      if (!closed) for (const r of routes) assert.ok(d0[r[0]] <= d0[r[r.length - 1]] + 1e-9);
      // 단일 피더 안에서 순서를 뒤집어도 더 좋아지지 않는다(2-opt 수렴)
      for (const r of routes) {
        const base = routeCost(r, d0, d, closed);
        for (let i = 0; i < r.length - 1; i++)
          for (let j = i + 1; j < r.length; j++) {
            const alt = r.slice(0, i).concat(r.slice(i, j + 1).reverse(), r.slice(j + 1));
            assert.ok(routeCost(alt, d0, d, closed) >= base - 1e-6);
          }
      }
    }
  }
});

// ── 케이블 ────────────────────────────────────────────────────────
test('케이블: 전압강하가 KEC 간이식과 맞는다', () => {
  // 3상 3선식 e = 30.8·L·I / (1000·A), 직류 2선식 e = 35.6·L·I / (1000·A) — 동, 20℃
  const lv = CABLE_FAMILIES['lv-cu'];
  const z240 = lv.sizes.find((z) => z.s === 240);
  const ac = circuitPerformance({ I: 250, L: 200, V: 800, kind: 'ac3', pf: 1 }, lv, z240, 1, 20);
  assert.ok(near(ac.vd, (30.8 * 200 * 250) / (1000 * 240), 0.03), `ac ${ac.vd}`);
  assert.ok(near(ac.lossW, 3 * 250 * 250 * 0.0754 * 0.2, 1e-9));
  const dcFam = CABLE_FAMILIES['dc-fcv-cu'];
  const z6 = dcFam.sizes.find((z) => z.s === 6);
  const dc = circuitPerformance({ I: 13.36, L: 100, V: 1206.4, kind: 'dc' }, dcFam, z6, 1, 20);
  assert.ok(near(dc.vd, (35.6 * 100 * 13.36) / (1000 * 6), 0.05), `dc ${dc.vd}`);
  assert.ok(near(dc.vdPct, (dc.vd / 1206.4) * 100, 1e-12));
  // 병렬 2조면 저항이 절반
  const ac2 = circuitPerformance({ I: 250, L: 200, V: 800, kind: 'ac3', pf: 1 }, lv, z240, 2, 20);
  assert.ok(near(ac2.vd, ac.vd / 2, 1e-12));
  // 온도 보정
  const hot = circuitPerformance({ I: 250, L: 200, V: 800, kind: 'ac3', pf: 1 }, lv, z240, 1, 90);
  assert.ok(near(hot.vd / ac.vd, 1 + 0.00393 * 70, 1e-9));
});

test('케이블: 최소 굵기 선정은 조건을 만족하는 가장 가는 단일 굵기', () => {
  const fam = CABLE_FAMILIES['lv-al'];
  const spec = { mode: 'min', minSize: 35, maxParallel: 4, install: 'duct', derate: 0.8, vdLimit: 1.5 };
  const ctx = { tempC: 20, lossValue: 0, price: (s) => unitPrice(fam, s, DEFAULT_PARAMS.econ, {}) };
  const I = 254;
  for (const L of [20, 80, 150, 300, 600]) {
    const c = { I, Idesign: I, L, V: 800, kind: 'ac3', pf: 1 };
    const e = sizeCircuit(c, fam, spec, ctx);
    assert.ok(e.okAmp && e.okVd, `L=${L}`);
    // 같은 병렬 수에서 한 단계 가는 굵기는 불만족이어야 한다
    const idx = fam.sizes.findIndex((z) => z.s === e.s);
    if (idx > 0) {
      const z = fam.sizes[idx - 1];
      const perf = circuitPerformance(c, fam, z, e.n, 20);
      const amp = z.amp.duct * 0.8 * e.n * parallelFactor(e.n);
      assert.ok(!(amp >= I && perf.vdPct <= 1.5) || (e.n > 1 && z.s < 70), `L=${L} 더 가는 ${z.s} 가 가능`);
    }
    // 병렬 수가 하나 적으면 어떤 굵기로도 안 돼야 한다
    if (e.n > 1) {
      for (const z of fam.sizes) {
        const perf = circuitPerformance(c, fam, z, e.n - 1, 20);
        const amp = z.amp.duct * 0.8 * (e.n - 1) * parallelFactor(e.n - 1);
        assert.ok(!(amp >= I && perf.vdPct <= 1.5 && (e.n - 1 === 1 || z.s >= 70)));
      }
    }
  }
  // 짧은 구간은 허용전류가 지배: 400㎟ (335 A × 0.8 = 268 A ≥ 254 A)
  assert.equal(sizeCircuit({ I, Idesign: I, L: 20, V: 800, kind: 'ac3', pf: 1 }, fam, spec, ctx).s, 400);
  // 고정 굵기 모드는 병렬 수만 늘린다
  const fx = sizeCircuit({ I, Idesign: I, L: 20, V: 800, kind: 'ac3', pf: 1 }, fam, { ...spec, mode: 'fixed', size: 185 }, ctx);
  assert.equal(fx.s, 185);
  assert.equal(fx.n, 2);
  // 경제 굵기는 손실 가치가 클수록 굵어진다(또는 같다)
  const lo = sizeCircuit({ I, Idesign: I, L: 150, V: 800, kind: 'ac3', pf: 1 }, fam, { ...spec, mode: 'econ' }, { ...ctx, lossValue: 0 });
  const hi = sizeCircuit({ I, Idesign: I, L: 150, V: 800, kind: 'ac3', pf: 1 }, fam, { ...spec, mode: 'econ' }, { ...ctx, lossValue: 5000 });
  assert.ok(hi.s * hi.n >= lo.s * lo.n);
  assert.ok(hi.lossW <= lo.lossW);
});

test('케이블: 단가·중량·손실 가치', () => {
  const mv = CABLE_FAMILIES['mv-cu'];
  const kg = metalKgPerM(mv, 325);
  assert.ok(near(kg.cu, 325 * 8.89e-3 * (1 + 1 / 3), 1e-12));
  const al = metalKgPerM(CABLE_FAMILIES['mv-al'], 400);
  assert.ok(near(al.al, 400 * 2.7e-3, 1e-12) && al.cu > 0);
  assert.equal(unitPrice(mv, 325, DEFAULT_PARAMS.econ, { 'mv-cu|325': 70000 }), 70000);
  assert.ok(unitPrice(CABLE_FAMILIES['lv-cu'], 240, DEFAULT_PARAMS.econ, {}) > 4 * unitPrice(CABLE_FAMILIES['lv-al'], 240, DEFAULT_PARAMS.econ, {}));
  // 750 h × 160 원/kWh × 연금현가(5%, 20년 = 12.4622) / 1000
  assert.ok(near(lossValuePerW({ lossHours: 750, energyPrice: 160, years: 20, discount: 5 }), 0.75 * 160 * 12.46221, 1e-5));
  assert.ok(near(lossValuePerW({ lossHours: 750, energyPrice: 160, years: 20, discount: 0 }), 0.75 * 160 * 20, 1e-12));
});

// ── 전체 계산 ─────────────────────────────────────────────────────
test('전체: 기본 시나리오의 수지가 맞는다', () => {
  const r = evaluate(DEFAULT_PARAMS);
  const p = r.params;
  assert.equal(r.warnings.filter((w) => w.level === 'error').length, 0);
  // 용량
  assert.ok(near(r.totals.dcKwp, r.tables.length * r.dims.tableKwp, 1e-12));
  assert.ok(near(r.devices.reduce((s, d) => s + d.kwp, 0), r.totals.dcKwp, 1e-9));
  assert.equal(r.devices.reduce((s, d) => s + d.strings, 0), r.totals.nStrings);
  assert.ok(near(r.stations.reduce((s, S) => s + S.kva, 0), r.devices.length * p.inverter.maxKva, 1e-9));
  // 회로 수
  assert.equal(r.stat.dcString.circuits, r.totals.nStrings);
  assert.equal(r.stat.lv.circuits, r.devices.length);
  assert.equal(r.stat.mv.circuits, r.mvSegs.length);
  assert.equal(r.stat.dcMain.circuits, 0);
  // 물량표 합 = 구분별 합
  for (const cat of ['dcString', 'lv', 'mv']) {
    const rows = r.boq.filter((b) => b.cat === cat);
    assert.ok(near(rows.reduce((s, b) => s + b.cableLen, 0), r.stat[cat].cableLen, 1e-9));
    assert.ok(near(rows.reduce((s, b) => s + b.cost, 0), r.stat[cat].cost, 1e-9));
    assert.equal(rows.reduce((s, b) => s + b.circuits, 0), r.stat[cat].circuits);
  }
  assert.ok(near(r.cost.cable, r.boq.reduce((s, b) => s + b.cost, 0), 1e-9));
  // 케이블 연장 = 도체 수 × 병렬 수 × 회로 길이
  for (const b of r.boq) {
    const k = b.cat === 'dcString' || b.cat === 'dcMain' ? 2 : 3;
    assert.ok(near(b.cableLen, k * b.parallel * b.circuitLen, 1e-9), `${b.cat} ${b.size}`);
  }
  // 피더: 모든 수배전반이 한 번씩, 한도 이내
  const seen = new Set();
  for (const f of r.feeders) {
    assert.ok(f.kva / 1000 <= p.mv.feederMaxMva + 1e-9);
    for (const s of f.stations) {
      assert.ok(!seen.has(s));
      seen.add(s);
    }
  }
  assert.equal(seen.size, r.stations.length);
  // 22.9kV 구간 전류 = 하류 수배전반 용량 합
  for (const f of r.feeders) {
    const segs = r.mvSegs.filter((g) => g.feeder === f.id);
    assert.equal(segs.length, f.stations.length);
    segs.forEach((g, k) => {
      const down = f.stations.slice(k).reduce((s, si) => s + r.stations[si].kva, 0);
      assert.ok(near(g.kvaDesign, down, 1e-9));
      assert.ok(near(g.I, (down * 1000) / (Math.sqrt(3) * 22900), 1e-9));
      assert.ok(g.okAmp);
    });
  }
});

test('전체: 케이블 길이가 독립 계산과 일치한다', () => {
  for (const placement of ['roadside', 'center']) {
    const r = evaluate(withSet({ 'inverter.placement': placement }));
    const p = r.params;
    // DC: 테이블 끝에서 기기까지 맨해튼 거리로 다시 계산
    let dc = 0;
    for (const d of r.devices) {
      for (const m of d.tables) {
        const T = r.tables[m.t];
        const dx = d.ax < T.x0 ? T.x0 - d.ax : d.ax > T.x1 ? d.ax - T.x1 : 0;
        dc += m.n * 2 * ((dx + Math.abs(T.y - d.ay)) * p.cables.slack + p.cables.dcString.endAllow);
      }
    }
    assert.ok(near(dc, r.stat.dcString.cableLen, 1e-9), placement);
    // 저압: 도로망 경로는 직선거리보다 짧을 수 없고, 직사각형 부지에서는 맨해튼 거리 이상이다
    for (const d of r.devices) {
      const S = r.stations[d.station];
      const route = (d.colLen - p.cables.lv.endAllow) / p.cables.slack;
      const manhattan = Math.abs(d.ax - S.x) + Math.abs(d.ay - S.y);
      assert.ok(route >= manhattan - 1e-6, `${placement} 기기 ${d.id}: ${route} < ${manhattan}`);
      assert.ok(route <= manhattan * 3 + 400, `${placement} 기기 ${d.id}: 경로가 지나치게 김 ${route} vs ${manhattan}`);
    }
    // 22.9kV: 구간 경로도 맨해튼 거리 이상
    for (const g of r.mvSegs) {
      const a = g.from < 0 ? r.substation : r.stations[g.from];
      const b = g.to < 0 ? r.substation : r.stations[g.to];
      assert.ok(g.route >= Math.abs(a.x - b.x) + Math.abs(a.y - b.y) - 1e-6);
      // 그려지는 꺾은선 길이 = 경로 길이
      let len = 0;
      for (let i = 2; i < g.pts.length; i += 2) len += Math.hypot(g.pts[i] - g.pts[i - 2], g.pts[i + 1] - g.pts[i - 1]);
      assert.ok(near(len, g.route, 1e-9, 1e-6));
    }
    // 트렌치: 저압이 지나는 간선 길이 합이 독립 합산과 같다
    const lvTrench = r.edges.filter((e) => e.lv > 0).reduce((s, e) => s + Math.hypot(e.x1 - e.x2, e.y1 - e.y2), 0);
    assert.ok(near(lvTrench, r.trench.lvRoute, 1e-9, 1e-6));
    // 열 수를 곱한 트렌치 연장도 간선별로 다시 합산한 값과 같다
    const g = p.cables.grouping;
    const lvLines = r.edges.reduce((s, e) => s + Math.ceil(e.lv / g.lvPerTrench) * Math.hypot(e.x1 - e.x2, e.y1 - e.y2), 0);
    assert.ok(near(lvLines, r.trench.lv, 1e-9, 1e-6));
    assert.ok(r.trench.total >= r.trench.route - 1e-6);
    // 간선별 회선 수 × 길이의 합 = 회로 경로 길이의 합
    const lvFlow = r.edges.reduce((s, e) => s + e.lv * Math.hypot(e.x1 - e.x2, e.y1 - e.y2), 0);
    const lvRoute = r.devices.reduce((s, d) => s + (d.colLen - p.cables.lv.endAllow) / p.cables.slack, 0);
    assert.ok(near(lvFlow, lvRoute, 1e-9, 1e-3), `${placement} 저압 흐름 ${lvFlow} vs ${lvRoute}`);
    const mvFlow = r.edges.reduce((s, e) => s + e.mv * Math.hypot(e.x1 - e.x2, e.y1 - e.y2), 0);
    assert.ok(near(mvFlow, r.mvSegs.reduce((s, g) => s + g.route, 0), 1e-9, 1e-3));
  }
});

test('전체: 설계 변수의 방향성이 물리적으로 맞다', () => {
  const cache = {};
  const run = (kv) => summarize(evaluate(withSet(kv), cache));
  // 수배전반을 늘리면 저압은 줄고 22.9kV 는 늘어난다
  const few = run({ 'station.count': 6 });
  const many = run({ 'station.count': 40 });
  assert.ok(many.kmCircuitLv < few.kmCircuitLv * 0.6, `${many.kmCircuitLv} vs ${few.kmCircuitLv}`);
  assert.ok(many.kmCircuitMv > few.kmCircuitMv);
  assert.ok(many.costLv < few.costLv);
  // 인버터 배치: DC 스트링 길이는 어레이 내부 < 도로변 < 수배전반 집중
  const center = run({ 'inverter.placement': 'center' });
  const road = run({ 'inverter.placement': 'roadside' });
  const stn = run({ 'inverter.placement': 'station' });
  assert.ok(center.kmDcString < road.kmDcString && road.kmDcString < stn.kmDcString);
  assert.ok(center.kmLv > road.kmLv && road.kmLv > stn.kmLv);
  // 동 → 알루미늄: 같은 조건이면 굵어지고 동 사용량은 줄어든다
  const cu = run({ 'cables.lv.family': 'lv-cu' });
  const al = run({ 'cables.lv.family': 'lv-al' });
  assert.ok(cu.cuTon > al.cuTon && cu.alTon < al.alTon);
  assert.ok(cu.costLv > al.costLv);
  // 22.9kV 구성: 방사형 ≥ 직렬, 루프 > 직렬
  const chain = run({ 'mv.topology': 'chain' });
  const radial = run({ 'mv.topology': 'radial' });
  const loop = run({ 'mv.topology': 'loop' });
  assert.ok(radial.kmCircuitMv >= chain.kmCircuitMv - 1e-9);
  assert.ok(loop.kmCircuitMv > chain.kmCircuitMv);
  // 전압강하 한도를 조이면 케이블비가 늘고 손실은 준다
  const loose = run({ 'cables.lv.vdLimit': 3, 'cables.dcString.vdLimit': 3 });
  const tight = run({ 'cables.lv.vdLimit': 0.8, 'cables.dcString.vdLimit': 0.8 });
  assert.ok(tight.costCable > loose.costCable && tight.lossKw < loose.lossKw);
  // 경제 굵기는 총비용(케이블 + 손실)을 낮춘다
  const econ = run({ 'cables.lv.mode': 'econ', 'cables.dcString.mode': 'econ', 'cables.mv.mode': 'econ' });
  assert.ok(econ.costTotal <= road.costTotal + 1);
  // 여유율은 길이에 그대로 반영된다
  const slack = run({ 'cables.slack': 1.1 });
  assert.ok(slack.kmDcString > road.kmDcString);
});

test('전체: 센트럴 인버터·사용자 부지·수동 위치', () => {
  const c = evaluate(withSet({ 'inverter.type': 'central', 'station.count': 25 }));
  assert.equal(c.collector, 'dcMain');
  assert.equal(c.stat.lv.circuits, 0);
  assert.equal(c.stat.dcMain.circuits, c.devices.length);
  assert.ok(near(c.totals.acKw, c.totals.dcKwp / 1.1, 1e-9));
  assert.equal(c.warnings.filter((w) => w.level === 'error').length, 0, JSON.stringify(c.warnings));

  for (const key of Object.keys(SITE_PRESETS)) {
    for (const placement of ['center', 'roadside', 'station']) {
      const r = evaluate(withSet({ 'site.mode': 'polygon', 'site.polygon': SITE_PRESETS[key].polygon, 'inverter.placement': placement, 'mv.substation.preset': 'SW' }));
      assert.equal(r.warnings.filter((w) => w.level === 'error').length, 0, `${key}/${placement}: ${JSON.stringify(r.warnings)}`);
      assert.ok(Number.isFinite(r.totals.cableLen) && r.totals.cableLen > 0);
      for (const d of r.devices) assert.ok(Number.isFinite(d.colLen));
      for (const g of r.mvSegs) assert.ok(Number.isFinite(g.route));
    }
  }

  const base = evaluate(DEFAULT_PARAMS);
  const s0 = base.stations[0];
  const moved = evaluate(withSet({ 'station.overrides': { 0: [s0.x + 300, s0.y + 200] } }));
  assert.ok(moved.stations[0].manual);
  assert.ok(moved.stations[0].colLen > s0.colLen);
  assert.ok(Math.hypot(moved.stations[0].x - s0.x, moved.stations[0].y - s0.y) > 100);
});

test('전체: 캐시를 써도 결과가 같고, 스윕이 돈다', async () => {
  const cache = {};
  const a = summarize(evaluate(DEFAULT_PARAMS, cache));
  const b = summarize(evaluate(withSet({ 'station.count': 12 }), cache));
  const a2 = summarize(evaluate(DEFAULT_PARAMS, cache));
  const a3 = summarize(evaluate(DEFAULT_PARAMS));
  assert.deepEqual(a, a2);
  assert.deepEqual(a, a3);
  assert.notDeepEqual(a, b);
  let steps = 0;
  const sw = await runSweep(DEFAULT_PARAMS, { path: 'station.count', values: [8, 16, 32] }, { path: 'inverter.placement', values: ['center', 'roadside'] }, cache, () => {
    steps++;
  });
  assert.equal(sw.rows.length, 6);
  assert.equal(steps, 6);
  assert.deepEqual(sw.rows.map((r) => r.summary.nStations), [8, 16, 32, 8, 16, 32]);
});

test('입력 정리: 이상한 값이 들어와도 계산이 깨지지 않는다', () => {
  const r = evaluate({ layout: { dcMWp: 'abc', rowPitch: -3 }, station: { count: 100000 }, inverter: { ratedKw: 0 }, cables: { lv: { maxParallel: 0 } } });
  assert.ok(Number.isFinite(r.totals.cableLen));
  assert.ok(r.ms < 5000, `극단 입력 계산 시간 ${r.ms} ms`);
  const tiny = evaluate({ layout: { dcMWp: 0.5 }, station: { count: 3 } });
  assert.ok(tiny.totals.nDevices >= 1 && tiny.stations.length >= 1);
  const none = evaluate({ site: { mode: 'polygon', polygon: [[0, 0], [20, 0], [20, 20], [0, 20]] } });
  assert.equal(none.tables.length, 0);
  assert.ok(none.warnings.some((w) => w.level === 'error'));
});

// ── 트렌치 점유와 저감 ────────────────────────────────────────────
test('저감: 회선 수별 계수와 트렌치 열 나누기', () => {
  assert.equal(groupFactor('lv', 1, 0.25), 1);
  assert.equal(groupFactor('lv', 3, 0.25), 0.8); // 제조사 자료·IEC 표와 같은 값
  assert.equal(groupFactor('lv', 4, 0), 0.65);
  assert.equal(groupFactor('lv', 6, 0.5), 0.8);
  assert.equal(groupFactor('lv', 99, 0.25), 0.56); // 표 끝 값에서 멈춤
  assert.equal(groupFactor('mv', 2), 0.88);
  assert.equal(groupFactor('lv', 3, 0.25, 'air'), 0.82);
  for (const sp of [0, 0.25, 0.5]) for (let n = 2; n <= 12; n++) assert.ok(groupFactor('lv', n, sp) <= groupFactor('lv', n - 1, sp));
  for (let n = 1; n <= 12; n++) assert.ok(groupFactor('lv', n, 0) <= groupFactor('lv', n, 0.25) && groupFactor('lv', n, 0.25) <= groupFactor('lv', n, 0.5));
  assert.deepEqual(trenchBanks(0, 6), { banks: 0, perBank: 0 });
  assert.deepEqual(trenchBanks(6, 6), { banks: 1, perBank: 6 });
  assert.deepEqual(trenchBanks(7, 6), { banks: 2, perBank: 4 });
  assert.deepEqual(trenchBanks(14, 6), { banks: 3, perBank: 5 });
  // 12.5 kA, 0.5 s: 동 61.8㎟, 알루미늄 94.0㎟
  assert.ok(near(shortCircuitMinSize('Cu', 12.5, 0.5), (12500 * Math.sqrt(0.5)) / 143, 1e-12));
  assert.ok(near(shortCircuitMinSize('Al', 12.5, 0.5), 94.03, 1e-3));
  assert.equal(shortCircuitMinSize('Cu', 0, 0.5), 0);
});

test('저감: 회로마다 가장 붐비는 구간의 회선 수로 계수가 정해진다', () => {
  const r = evaluate(DEFAULT_PARAMS);
  const g = r.params.cables.grouping;
  assert.ok(g.auto);
  const maxLv = r.edges.reduce((m, e) => Math.max(m, e.lv), 0);
  assert.equal(maxLv, r.trench.maxLv);
  let seenCrowded = false;
  for (const d of r.devices) {
    assert.ok(d.colGroup >= 1 && d.colGroup <= g.lvPerTrench);
    assert.equal(d.colGf, groupFactor('lv', d.colGroup, g.spacing, 'duct'));
    if (d.colGroup > 1) seenCrowded = true;
    // 고른 굵기는 그 계수를 곱한 허용전류로 설계전류를 감당한다
    const fam = CABLE_FAMILIES[r.params.cables.lv.family];
    const z = fam.sizes.find((q) => q.s === d.colSize);
    const amp = z.amp.duct * r.params.cables.lv.derate * d.colGf * d.colN * parallelFactor(d.colN);
    assert.ok(amp >= d.colI - 1e-6, `기기 ${d.id}: ${amp} < ${d.colI}`);
  }
  assert.ok(seenCrowded);
  assert.ok(near(r.stat.lv.gfMin, Math.min(...r.devices.map((d) => d.colGf)), 1e-12));
  // 관로를 밀착시키면 더 굵어지고, 넓히면 가늘어진다
  const tight = summarize(evaluate(withSet({ 'cables.grouping.spacing': 0 })));
  const wide = summarize(evaluate(withSet({ 'cables.grouping.spacing': 0.5 })));
  const base = summarize(r);
  assert.ok(tight.costLv >= base.costLv && base.costLv >= wide.costLv);
  assert.ok(tight.costLv > wide.costLv);
  // 트렌치 한 열의 수용 한도를 줄이면 열이 늘어 트렌치 연장이 길어진다.
  // 노선 길이는 비슷하다: 저감이 달라져 굵기가 커지기 시작하는 길이가 바뀌므로 수배전반 자리가 조금 옮겨질 수는 있다.
  const few = summarize(evaluate(withSet({ 'cables.grouping.lvPerTrench': 2 })));
  assert.ok(few.kmTrench > base.kmTrench);
  assert.ok(Math.abs(few.kmTrenchRoute / base.kmTrenchRoute - 1) < 0.1, `${few.kmTrenchRoute} vs ${base.kmTrenchRoute}`);
  assert.ok(few.kmTrench / few.kmTrenchRoute > base.kmTrench / base.kmTrenchRoute);
  // 수배전반을 줄이면 한 구간에 몰리는 회선과 트렌치 열 수가 늘어난다
  const conc = evaluate(withSet({ 'station.count': 5 }));
  assert.ok(conc.trench.maxLv > r.trench.maxLv);
  assert.ok(conc.trench.maxLines > r.trench.maxLines);
  assert.ok(conc.trench.total / conc.trench.route > r.trench.total / r.trench.route);
  // 자동 저감을 끄면 계수는 1, 트렌치는 구간마다 한 열
  const off = evaluate(withSet({ 'cables.grouping.auto': false, 'cables.lv.derate': 0.8 }));
  for (const d of off.devices) assert.equal(d.colGf, 1);
  assert.ok(near(off.trench.total, off.trench.route, 1e-9));
});

test('저감: 수배전반 옆에 인버터를 모으면 DC 스트링이 몰려 트렌치 열이 늘어난다', () => {
  const r = evaluate(withSet({ 'inverter.placement': 'station' }));
  const g = r.params.cables.grouping;
  assert.ok(r.trench.maxDc > g.dcPerTrench);
  assert.equal(r.trench.maxLines, Math.max(...r.edges.map((e) => Math.max(Math.ceil(e.dc / g.dcPerTrench), Math.ceil(e.mv / g.mvPerTrench)))));
  assert.ok(r.trench.dc > 0 && r.trench.lv === 0);
  // 모든 스트링이 수배전반까지 오므로, 간선별 회로 수 × 길이의 합 ≤ 스트링 경로 길이의 합
  const flow = r.edges.reduce((s, e) => s + e.dc * Math.hypot(e.x1 - e.x2, e.y1 - e.y2), 0);
  const routes = r.stat.dcString.circuitLen - r.totals.nStrings * r.params.cables.dcString.endAllow;
  assert.ok(flow <= routes / r.params.cables.slack + 1e-3);
  assert.ok(flow > 0.2 * (routes / r.params.cables.slack)); // 나머지는 행을 따라 도로로 나오는 구간
});

// ── 인버터 위치 최적화 ────────────────────────────────────────────
test('배치: 비용 최적 위치는 어레이 내부·도로변보다 나쁘지 않다', () => {
  const cache = {};
  const total = (kv) => summarize(evaluate(withSet(kv), cache)).costTotal;
  for (const fam of ['lv-al', 'lv-cu']) {
    for (const trench of [true, false]) {
      const base = { 'cables.lv.family': fam, 'econ.includeTrench': trench };
      const c = total({ ...base, 'inverter.placement': 'center' });
      const rd = total({ ...base, 'inverter.placement': 'roadside' });
      const a = total({ ...base, 'inverter.placement': 'auto' });
      assert.ok(a <= Math.min(c, rd) * 1.02, `${fam}/트렌치 ${trench}: 최적 ${a / 1e8} vs 내부 ${c / 1e8}, 도로변 ${rd / 1e8}`);
    }
  }
  // 집전 케이블이 비싸면(동) 도로변으로, 싸고 트렌치비를 안 보면 어레이 안쪽으로 모인다
  const cu = evaluate(withSet({ 'inverter.placement': 'auto', 'cables.lv.family': 'lv-cu' }), cache);
  assert.ok(cu.totals.onRoadDevices > cu.devices.length * 0.9);
  const al = evaluate(withSet({ 'inverter.placement': 'auto', 'econ.includeTrench': false }), cache);
  assert.ok(al.totals.onRoadDevices < al.devices.length * 0.2);
  // 위치가 달라져도 스트링 배정과 용량 수지는 그대로
  assert.equal(al.devices.reduce((s, d) => s + d.strings, 0), al.totals.nStrings);
  assert.equal(al.stat.dcString.circuits, al.totals.nStrings);
  assert.equal(al.warnings.filter((w) => w.level === 'error').length, 0);
});

// ── 단락 강도 ─────────────────────────────────────────────────────
test('22.9kV: 단락 전류를 주면 그보다 가는 굵기를 쓰지 않는다', () => {
  const base = evaluate(DEFAULT_PARAMS);
  assert.ok(base.mvSegs.some((g) => g.size === 60));
  const r = evaluate(withSet({ 'mv.faultKa': 12.5, 'mv.faultSec': 0.5 }));
  assert.ok(near(r.scMin, 61.8, 1e-3));
  for (const g of r.mvSegs) assert.ok(g.size >= 200 && g.okSc); // 한전 표준 굵기 중 61.8㎟ 이상은 200㎟ 부터
  assert.ok(r.stat.mv.cost > base.stat.mv.cost);
  const all = evaluate(withSet({ 'mv.faultKa': 12.5, 'mv.faultSec': 0.5, 'cables.mv.stdOnly': false }));
  assert.ok(all.mvSegs.some((g) => g.size === 100));
  const bad = evaluate(withSet({ 'mv.faultKa': 63, 'mv.faultSec': 3 }));
  assert.ok(bad.warnings.some((w) => w.level === 'error' && /단락/.test(w.text)));
});

// ── 비용 기준 ─────────────────────────────────────────────────────
test('비용: 총비용은 포함하기로 한 항목의 합', () => {
  const on = evaluate(withSet({ 'econ.includeTrench': true, 'econ.includeStation': true, 'econ.includeLoss': true, 'econ.install.include': true }));
  assert.ok(near(on.cost.total, on.cost.cable + on.cost.installAll + on.cost.trenchAll + on.cost.stationAll + on.cost.lossNpv, 1e-12));
  // 포설비 = 가닥·m 당 단가 × 케이블 연장, 단말비 = 회로 × 도체 수 × 병렬 × 양 끝
  const ins = on.params.econ.install;
  const perM = { dcString: ins.dcPerM, lv: ins.lvPerM, mv: ins.mvPerM };
  const perT = { dcString: ins.dcTerm, lv: ins.lvTerm, mv: ins.mvTerm };
  const k = { dcString: 2, lv: 3, mv: 3 };
  const expect = on.boq.reduce((sum, b) => sum + b.cableLen * perM[b.cat] + b.circuits * k[b.cat] * b.parallel * 2 * perT[b.cat], 0);
  assert.ok(near(on.cost.installAll, expect, 1e-12));
  assert.ok(on.cost.installAll > 0.1 * on.cost.cable && on.cost.installAll < on.cost.cable);
  assert.ok(near(on.cost.trenchAll, on.trench.total * on.params.econ.trenchCost, 1e-12));
  assert.ok(near(on.cost.stationAll, on.stations.reduce((s, S) => s + 100e6 + S.kva * 30000, 0), 1e-12));
  const off = evaluate(withSet({ 'econ.includeTrench': false, 'econ.includeStation': false, 'econ.includeLoss': false, 'econ.install.include': false }));
  assert.ok(near(off.cost.total, off.cost.cable, 1e-12));
  assert.ok(off.cost.lossNpv > 0 && off.cost.loss === 0);
  assert.equal(summarize(off).costLossInc, 0);
  assert.ok(summarize(off).costLoss > 0);
});

test('형식 변환: 이전 버전 시나리오는 자동 저감을 끈 채로 옮겨진다', () => {
  const old = { name: '옛 안', cables: { lv: { derate: 0.8 }, mv: { derate: 0.85 } }, econ: { cuPrice: 14000 }, station: { count: 20 } };
  const m = migrateParams(old);
  assert.equal(m.v, 3);
  assert.equal(m.cables.grouping.auto, false);
  assert.equal(m.econ.includeTrench, false);
  assert.equal(m.econ.includeStation, false);
  assert.equal(m.econ.install.include, false);
  // 버전 2 로 저장된 것은 자동 저감은 그대로 두고 포설 공사비만 뺀다
  const v2 = migrateParams({ v: 2, name: 'v2 안', cables: { grouping: { auto: true } }, econ: { includeTrench: true, includeStation: true } });
  assert.equal(v2.cables.grouping.auto, true);
  assert.equal(v2.econ.install.include, false);
  const r2 = evaluate(v2);
  assert.equal(r2.cost.install, 0);
  assert.ok(r2.cost.installAll > 0);
  assert.ok(near(r2.cost.total, r2.cost.cable + r2.cost.trench + r2.cost.station + r2.cost.loss, 1e-12));
  assert.equal(old.v, undefined); // 원본은 건드리지 않는다
  const r = evaluate(m);
  assert.equal(r.params.cables.lv.derate, 0.8);
  for (const d of r.devices) assert.equal(d.colGf, 1);
  assert.equal(migrateParams(DEFAULT_PARAMS), DEFAULT_PARAMS);
});

// ── 자동 최적화 ───────────────────────────────────────────────────
test('최적화: 모든 조합을 계산하고 순위·파레토·영향을 낸다', async () => {
  const cache = {};
  let steps = 0;
  const sel = { placement: ['center', 'roadside', 'auto'], collector: ['lv-al', 'lv-cu'], stations: [12, 20, 32], sizing: ['min', 'econ'] };
  const res = await optimizeDesign(DEFAULT_PARAMS, sel, { objective: 'total' }, cache, () => {
    steps++;
  });
  assert.equal(res.runs.length, 36);
  assert.equal(steps, 36);
  assert.equal(res.total, 36);
  assert.equal(res.dims.length, 4);
  // 모든 조합이 한 번씩
  const seen = new Set(res.runs.map((r) => JSON.stringify(r.choice)));
  assert.equal(seen.size, 36);
  // 고른 값이 실제 계산에 반영됐다
  for (const r of res.runs) {
    assert.equal(r.summary.nStations, r.choice.stations);
    assert.equal(r.params.inverter.placement, r.choice.placement);
    assert.equal(r.params.cables.lv.family, r.choice.collector);
    assert.ok(near(r.value, r.summary.costTotal / 1e8, 1e-12));
  }
  // 순위는 목적값 오름차순이고 맨 앞이 최적
  for (let i = 1; i < res.order.length; i++) assert.ok(res.runs[res.order[i]].value >= res.runs[res.order[i - 1]].value);
  assert.equal(res.best, res.order[0]);
  const bestValue = res.runs[res.best].value;
  for (const r of res.runs) if (r.feasible) assert.ok(r.value >= bestValue - 1e-9);
  // 파레토: 경계 위의 어떤 안도 다른 가능한 안에 지배당하지 않는다
  assert.ok(res.pareto.length >= 1);
  for (const i of res.pareto) {
    const a = res.runs[i].summary;
    for (const r of res.runs) {
      if (!r.feasible) continue;
      const b = r.summary;
      assert.ok(!(b.costCapex < a.costCapex - 1e-6 && b.costLoss < a.costLoss - 1e-6), '지배당하는 안이 경계에 있음');
    }
  }
  // 영향: 변수마다 그 값을 고정했을 때의 최선. 그중 가장 좋은 값이 전체 최적과 같다
  assert.equal(res.effects.length, 4);
  for (const e of res.effects) {
    const bests = e.levels.map((l) => l.best).filter((v) => v !== null);
    assert.ok(near(Math.min(...bests), bestValue, 1e-9));
    assert.ok(near(e.spread, Math.max(...bests) - Math.min(...bests), 1e-9));
  }
  for (let i = 1; i < res.effects.length; i++) assert.ok(res.effects[i - 1].spread >= res.effects[i].spread);
  // 다시 계산해도 같은 답 (결정적)
  const again = await optimizeDesign(DEFAULT_PARAMS, sel, { objective: 'total' }, {});
  assert.deepEqual(again.runs[again.best].choice, res.runs[res.best].choice);
  assert.ok(near(again.runs[again.best].value, bestValue, 1e-9));
});

test('최적화: 제약·목적함수·중단', async () => {
  const cache = {};
  const sel = { stations: [8, 12, 16, 20, 32] };
  // 수배전반 최대 용량 6 MVA → 8·12·16대(12.4·8.3·6.2 MVA)는 탈락
  const res = await optimizeDesign(DEFAULT_PARAMS, sel, { objective: 'cable', maxStationMva: 6 }, cache);
  assert.equal(res.feasibleCount, 2);
  for (const r of res.runs) assert.equal(r.feasible, r.summary.stationMvaMax <= 6);
  assert.ok(res.runs.filter((r) => !r.feasible).every((r) => r.reasons.includes('수배전반 용량 초과')));
  assert.ok([20, 32].includes(res.runs[res.best].choice.stations));
  assert.ok(near(res.runs[res.best].value, OBJECTIVES.cable.get(res.runs[res.best].summary), 1e-12));
  // 목적함수가 다르면 순위 기준이 달라진다
  const len = await optimizeDesign(DEFAULT_PARAMS, sel, { objective: 'length' }, cache);
  assert.ok(near(len.runs[len.best].value, Math.min(...len.runs.map((r) => r.summary.kmTotal)), 1e-9));
  // 설비비를 넣으면 수배전반이 적은 쪽으로, 빼면 많은 쪽으로 기운다
  const withEq = await optimizeDesign(withSet({ 'econ.includeStation': true }), sel, { objective: 'total' }, cache);
  const noEq = await optimizeDesign(withSet({ 'econ.includeStation': false }), sel, { objective: 'total' }, cache);
  assert.ok(withEq.runs[withEq.best].choice.stations < noEq.runs[noEq.best].choice.stations);
  // 중단
  let n = 0;
  const cut = await optimizeDesign(DEFAULT_PARAMS, sel, {}, cache, () => ++n < 2);
  assert.ok(cut.stopped && cut.runs.length === 2);
  // 조합이 너무 많으면 거절
  await assert.rejects(() => optimizeDesign(DEFAULT_PARAMS, { stations: Array.from({ length: 50 }, (_, i) => i + 5), placement: ['center', 'roadside', 'auto', 'station'], collector: ['lv-al', 'lv-cu'], sizing: ['min', 'econ'], mvFamily: ['mv-cu', 'mv-al'] }, { maxRuns: 1000 }, cache));
});

// ── 굵기 표준화 ───────────────────────────────────────────────────
test('표준화: 굵기 종류 수를 제한하면 그 수 이하로만 쓰고, 고른 조합이 가장 싸다', () => {
  const free = evaluate(withSet({ 'cables.dcString.minSize': 4, 'station.count': 10 }));
  const kinds = (r, cat) => new Set(r.boq.filter((b) => b.cat === cat).map((b) => b.size));
  assert.ok(kinds(free, 'lv').size >= 3, `제한 없을 때 저압 굵기 ${kinds(free, 'lv').size}종`);
  let prev = Infinity;
  for (const K of [1, 2, 3]) {
    const r = evaluate(withSet({ 'cables.dcString.minSize': 4, 'station.count': 10, 'cables.lv.maxSizes': K, 'cables.mv.maxSizes': K, 'cables.dcString.maxSizes': K }));
    for (const cat of ['dcString', 'lv', 'mv']) assert.ok(kinds(r, cat).size <= K, `${cat}: ${kinds(r, cat).size}종 > ${K}`);
    assert.equal(r.warnings.filter((w) => w.level === 'error').length, 0);
    assert.equal(r.stat.lv.circuits, free.stat.lv.circuits);
    // 종류를 늘릴수록 케이블비는 줄거나 같다
    assert.ok(r.cost.cable <= prev + 1e-6);
    assert.ok(r.cost.cable >= free.cost.cable - 1e-6);
    prev = r.cost.cable;
    // 굵기를 올리기만 했으므로 전압강하는 한도 안, 손실은 줄거나 같다
    assert.ok(r.stat.lv.vdMax <= r.params.cables.lv.vdLimit + 1e-9);
    assert.ok(r.totals.lossW <= free.totals.lossW + 1e-6);
    // 저압: 가능한 모든 굵기 조합을 전부 따져 본 최소 비용과 같다 (병렬이 없는 경우)
    const need = free.devices.map((d) => ({ s: d.colSize, n: d.colN, len: d.colLen }));
    if (need.every((q) => q.n === 1) && r.devices.every((d) => d.colN === 1)) {
      const fam = CABLE_FAMILIES['lv-al'];
      const price = (s2) => unitPrice(fam, s2, r.params.econ, {});
      const req = Array.from(new Set(need.map((q) => q.s))).sort((x, y) => x - y);
      let best = Infinity;
      for (let mask = 1; mask < 1 << req.length; mask++) {
        const set = req.filter((_, i) => mask & (1 << i));
        if (set.length > K || set[set.length - 1] !== req[req.length - 1]) continue;
        const cost = need.reduce((sum, q) => sum + 3 * q.len * price(set.find((s2) => s2 >= q.s)), 0);
        if (cost < best) best = cost;
      }
      assert.ok(near(r.stat.lv.cost, best, 1e-9), `K=${K}: ${r.stat.lv.cost} vs 전수 ${best}`);
    }
  }
  // 1종류면 모든 회로가 가장 굵은 필요 굵기를 쓴다
  const one = evaluate(withSet({ 'cables.lv.maxSizes': 1 }));
  const top = Math.max(...evaluate(DEFAULT_PARAMS).devices.map((d) => d.colSize));
  assert.ok(one.devices.every((d) => d.colSize === top));
});

// ── 제외 구역 ─────────────────────────────────────────────────────
test('제외 구역: 구조물과 경로가 피해 가고, 모든 기기가 이어진다', () => {
  const site = {
    'site.mode': 'polygon',
    'site.polygon': [[0, 0], [1400, 0], [1400, 900], [0, 900]],
    'site.holes': [[[400, 300], [650, 300], [650, 520], [400, 520]], [[900, 600], [1010, 640], [980, 760], [880, 720]]],
  };
  const open = evaluate(withSet({ ...site, 'site.holes': [], 'site.capToTarget': false }));
  for (const placement of ['roadside', 'center', 'auto', 'station']) {
    const r = evaluate(withSet({ ...site, 'inverter.placement': placement, 'site.capToTarget': false }));
    assert.equal(r.site.holes.length, 2);
    assert.equal(r.warnings.filter((w) => w.level === 'error').length, 0, `${placement}: ${JSON.stringify(r.warnings)}`);
    const hd = r.dims.tableDepth / 2;
    for (const T of r.tables) for (const h of r.site.holes) assert.ok(!rectTouchesPolygon(h, T.x0, T.y - hd, T.x1, T.y + hd, r.params.layout.setback - 1e-6), `${placement}: 구조물이 제외 구역에 닿음`);
    // 케이블이 지나는 간선의 가운데 점이 제외 구역 안쪽에 있으면 안 된다(둘레는 허용)
    for (const e of r.edges) {
      const mx = (e.x1 + e.x2) / 2;
      const my = (e.y1 + e.y2) / 2;
      for (const h of r.site.holes) assert.ok(!(pointInPolygon(mx, my, h) && distToBoundary(mx, my, h) > 0.01), `${placement}: 경로가 제외 구역을 관통`);
    }
    for (const g of r.mvSegs) {
      for (let i = 2; i < g.pts.length; i += 2) {
        const mx = (g.pts[i] + g.pts[i - 2]) / 2;
        const my = (g.pts[i + 1] + g.pts[i - 1]) / 2;
        for (const h of r.site.holes) assert.ok(!(pointInPolygon(mx, my, h) && distToBoundary(mx, my, h) > 0.01));
      }
    }
    for (const d of r.devices) assert.ok(Number.isFinite(d.colLen));
    assert.equal(r.stat.dcString.circuits, r.totals.nStrings);
    // 제외 구역만큼 들어가는 용량과 면적이 줄어든다
    assert.ok(r.totals.fitKwp < open.totals.fitKwp);
    assert.ok(near(r.site.area, 1400 * 900 - 250 * 220 - 13600, 1e-9, 1), `면적 ${r.site.area}`);
  }
  // 자동 직사각형에서는 제외 구역을 쓰지 않는다
  const auto = evaluate(withSet({ 'site.holes': site['site.holes'] }));
  assert.equal(auto.site.holes.length, 0);
  assert.equal(auto.tables.length, evaluate(DEFAULT_PARAMS).tables.length);
});

// ── 단가 가정 민감도 ──────────────────────────────────────────────
test('민감도: 계수로 다시 구한 비용이 원래 계산과 같다', () => {
  for (const kv of [{}, { 'inverter.placement': 'center', 'cables.lv.family': 'lv-cu' }, { 'inverter.type': 'central' }, { 'cables.priceOverrides': { 'lv-al|400': 12345 }, 'econ.includeStation': false }]) {
    const r = evaluate(withSet(kv));
    const c = recost(r.cost.model, r.params.econ);
    assert.ok(near(c.cable, r.cost.cable, 2e-4), `케이블 ${c.cable} vs ${r.cost.cable}`); // m 당 단가를 원 단위로 반올림한 차이
    assert.ok(near(c.install, r.cost.install, 1e-12));
    assert.ok(near(c.trench, r.cost.trench, 1e-12));
    assert.ok(near(c.station, r.cost.station, 1e-12));
    assert.ok(near(c.loss, r.cost.loss, 1e-12));
    assert.ok(near(c.total, r.cost.total, 2e-4));
    // 단가를 바꿔 다시 계산한 것과도 같다 (설계가 단가에 의존하지 않는 설정에서)
    if (!kv['cables.priceOverrides']) {
      const r2 = evaluate(withSet({ ...kv, 'econ.cuPrice': 9000, 'econ.trenchCost': 90000, 'econ.energyPrice': 250 }));
      const c2 = recost(r.cost.model, r2.params.econ);
      assert.ok(near(c2.total, r2.cost.total, 3e-4), `${JSON.stringify(kv)}: ${c2.total} vs ${r2.cost.total}`);
    }
  }
});

test('민감도: 찾은 임계값 바로 안쪽에서는 최적안이 그대로이고 바깥에서는 바뀐다', async () => {
  const cache = {};
  const res = await optimizeDesign(DEFAULT_PARAMS, { placement: ['center', 'roadside'], collector: ['lv-al', 'lv-cu'], stations: [12, 16, 20, 25], mvFamily: ['mv-cu', 'mv-al'] }, { objective: 'total' }, cache);
  const econ = normalizeParams(DEFAULT_PARAMS).econ;
  const sens = sensitivity(res, econ);
  assert.ok(sens && sens.rows.length >= 5);
  const bestAt = (e) => {
    let bi = -1;
    let bv = Infinity;
    res.runs.forEach((r, i) => {
      if (!r.feasible) return;
      const v = recost(r.summary.costModel, e).total;
      if (v < bv) {
        bv = v;
        bi = i;
      }
    });
    return bi;
  };
  assert.equal(bestAt(econ), sens.baseRun);
  const setters = { cu: (e, v) => (e.cuPrice = v), al: (e, v) => (e.alPrice = v), trench: (e, v) => (e.trenchCost = v), stationFixed: (e, v) => (e.stationFixed = v), xfmr: (e, v) => (e.transformerPerKva = v), energy: (e, v) => (e.energyPrice = v), install: (e, v) => (e.installScale = v) };
  let flips = 0;
  for (const row of sens.rows) {
    for (const [side, f] of [['low', row.low], ['high', row.high]]) {
      if (!f) continue;
      flips++;
      const inside = clone(econ);
      const outside = clone(econ);
      const dir = side === 'low' ? 1 : -1; // 안쪽 = 기준값 쪽
      setters[row.id](inside, f.value * (1 + 0.02 * dir));
      setters[row.id](outside, f.value * (1 - 0.02 * dir));
      assert.equal(bestAt(inside), sens.baseRun, `${row.label} ${side}: 임계값 안쪽인데 최적이 바뀜`);
      assert.notEqual(bestAt(outside), sens.baseRun, `${row.label} ${side}: 임계값 바깥인데 최적이 그대로`);
      assert.equal(bestAt(outside), f.run);
      assert.ok(f.changed.length >= 1);
    }
    assert.ok(row.regretHalf >= -1e-3 && row.regretDouble >= -1e-3);
    // 임계값이 절반~두 배 범위 밖이면 그 범위에서의 손해는 0
    if (!row.low || row.low.mult < 0.5) assert.ok(row.regretHalf < 1e3);
    if (!row.high || row.high.mult > 2) assert.ok(row.regretDouble < 1e3);
  }
  assert.ok(flips >= 3, `임계값 ${flips}개`);
  // 단가와 무관한 목적값이면 분석하지 않는다
  const byLen = await optimizeDesign(DEFAULT_PARAMS, { stations: [12, 20] }, { objective: 'length' }, cache);
  assert.equal(sensitivity(byLen, econ), null);
});

// ── 내부망 전압 (22.9kV · 33kV) ───────────────────────────────────
const at33 = (kv = {}) => setMvVoltage(withSet(kv), 33);

test('33kV: 전압 등급에 맞는 케이블 계열과 피더 한도로 맞춰진다', () => {
  assert.equal(mvClassOf(22.9).id, '22.9');
  assert.equal(mvClassOf(25.8).id, '22.9');
  assert.equal(mvClassOf(33).id, '33');
  assert.equal(mvClassOf(34.5).id, '33');
  assert.equal(mvName(22.9), '22.9kV');
  assert.equal(mvName(33), '33kV');
  assert.equal(mvFamilyFor('mv-cu', 33), 'mv33-cu');
  assert.equal(mvFamilyFor('mv-al', 33), 'mv33-al');
  assert.equal(mvFamilyFor('mv33-al', 22.9), 'mv-al');
  assert.equal(mvFamilyFor('mv33-cu', 33), 'mv33-cu');
  assert.equal(mvFamilyFor('없는 계열', 33), 'mv33-cu');
  assert.equal(mvFamilyFor('lv-al', 22.9), 'mv-cu'); // 내부망 계열이 아니면 그 등급의 동 계열

  // 전압을 바꾸면 피더 한도는 같은 전류로, 케이블은 같은 재질의 그 등급 계열로
  const amps = (q) => (q.mv.feederMaxMva * 1000) / (Math.sqrt(3) * q.mv.voltageKv);
  const p = clone(DEFAULT_PARAMS);
  const a0 = amps(p);
  setMvVoltage(p, 33);
  assert.equal(p.mv.voltageKv, 33);
  assert.equal(p.mv.feederMaxMva, 21.6);
  assert.ok(Math.abs(amps(p) - a0) / a0 < 0.003);
  assert.equal(p.cables.mv.family, 'mv33-cu');
  const sizes33 = CABLE_FAMILIES['mv33-cu'].sizes.map((z) => z.s);
  assert.ok(sizes33.includes(p.cables.mv.size) && sizes33.includes(p.cables.mv.minSize));
  assert.ok(CABLE_FAMILIES['mv33-cu'].installs[p.cables.mv.install]);
  // 되돌리면 원래대로이고, 여러 번 오가도 값이 밀려나지 않는다
  setMvVoltage(p, 22.9);
  assert.deepEqual(p, clone(DEFAULT_PARAMS));
  for (let i = 0; i < 5; i++) {
    setMvVoltage(p, 33);
    setMvVoltage(p, 22.9);
  }
  assert.deepEqual(p, clone(DEFAULT_PARAMS));
  setMvVoltage(p, 22.9); // 같은 전압이면 아무것도 바뀌지 않는다
  assert.deepEqual(p, clone(DEFAULT_PARAMS));
  assert.equal(at33({ 'cables.mv.family': 'mv-al' }).cables.mv.family, 'mv33-al');

  // 전압 값만 바꿔 넣은 시나리오(예전 저장분, 스윕)도 계열은 등급을 따라간다
  const r = evaluate(withSet({ 'mv.voltageKv': 33, 'cables.mv.family': 'mv-al' }));
  assert.equal(r.params.cables.mv.family, 'mv33-al');
  assert.equal(r.mvName, '33kV');
  assert.ok(r.boq.filter((b) => b.cat === 'mv').length > 0 && r.boq.filter((b) => b.cat === 'mv').every((b) => b.family === 'mv33-al'));
  assert.equal(evaluate(DEFAULT_PARAMS).mvName, '22.9kV');
  // 33kV 계열 표는 굵기가 늘면 허용전류가 늘고 저항이 준다
  for (const id of ['mv33-cu', 'mv33-al']) {
    const fam = CABLE_FAMILIES[id];
    assert.equal(fam.kvClass, '33');
    for (let i = 1; i < fam.sizes.length; i++) {
      for (const k of Object.keys(fam.installs)) assert.ok(fam.sizes[i].amp[k] > fam.sizes[i - 1].amp[k], `${id} ${k} ${fam.sizes[i].s}`);
      assert.ok(fam.sizes[i].r20 < fam.sizes[i - 1].r20);
      assert.ok(fam.sizes[i].x < fam.sizes[i - 1].x);
    }
    // 1공 3조 < 1공 1조 < 직매
    for (const z of fam.sizes) assert.ok(z.amp.duct < z.amp.duct1 && z.amp.duct1 < z.amp.direct, `${id} ${z.s}`);
  }
  // 같은 굵기·같은 포설이면 알루미늄 허용전류는 동의 0.75~0.85배
  CABLE_FAMILIES['mv33-cu'].sizes.forEach((z, i) => {
    const ratio = CABLE_FAMILIES['mv33-al'].sizes[i].amp.duct / z.amp.duct;
    assert.ok(ratio > 0.75 && ratio < 0.85, `${z.s}: ${ratio}`);
  });
  // 표 값 대조: IEC 60502-2 표 B.2 의 동 300㎟ 는 관로 504 A·직매 526 A (지중 20℃, 1.5 K·m/W).
  // 여기에 지중 25℃ 0.96, 토양 1.0 K·m/W 1.14(관로)·1.19(직매)를 곱한 값이 들어 있어야 한다.
  const cu300 = CABLE_FAMILIES['mv33-cu'].sizes.find((z) => z.s === 300);
  assert.equal(cu300.amp.duct1, Math.round(504 * 0.96 * 1.14));
  assert.equal(cu300.amp.direct, Math.round(526 * 0.96 * 1.19));
  assert.equal(cu300.amp.duct, Math.round(504 * 0.96 * 1.14 * 0.9));
  const al400 = CABLE_FAMILIES['mv33-al'].sizes.find((z) => z.s === 400);
  assert.equal(al400.amp.duct1, Math.round(451 * 0.96 * 1.14));
  assert.equal(al400.amp.direct, Math.round(470 * 0.96 * 1.19));
});

test('33kV: 같은 구성에서 전류는 전압에 반비례하고 손실은 그 제곱으로 준다', () => {
  // 피더 구성이 같아지도록 방사형(수배전반마다 단독 회선), 굵기는 고정
  const a = evaluate(withSet({ 'mv.topology': 'radial', 'cables.mv.mode': 'fixed', 'cables.mv.size': 325 }));
  const p = at33({ 'mv.topology': 'radial', 'cables.mv.mode': 'fixed', 'cables.mv.size': 325 });
  assert.equal(p.cables.mv.size, 300);
  const b = evaluate(p);
  assert.equal(a.mvSegs.length, b.mvSegs.length);
  assert.ok(a.mvSegs.length >= 20);
  const k = 22.9 / 33;
  a.mvSegs.forEach((g, i) => {
    const h = b.mvSegs[i];
    assert.equal(g.to, h.to);
    assert.ok(near(g.route, h.route, 1e-12));
    assert.ok(near(h.Idesign / g.Idesign, k, 1e-9));
    assert.ok(near(h.I / g.I, k, 1e-9));
    assert.equal(g.parallel, 1);
    assert.equal(h.parallel, 1);
    assert.equal(h.size, 300);
  });
  // 손실 = 3·I²·R·L 이므로 (22.9/33)² × (300㎟ 저항 / 325㎟ 저항)
  assert.ok(near(b.stat.mv.lossW / a.stat.mv.lossW, k * k * (0.0601 / 0.0568), 1e-9));
  assert.ok(b.stat.mv.vdMax < a.stat.mv.vdMax * 0.6);
  // 내부망 앞 단계(DC 스트링, 저압, 수배전반 배정)는 전압과 무관하다
  assert.ok(near(a.stat.dcString.cableLen, b.stat.dcString.cableLen, 1e-12));
  assert.ok(near(a.stat.lv.cost, b.stat.lv.cost, 1e-12));
  assert.deepEqual(a.stations.map((S) => [S.node, S.kva]), b.stations.map((S) => [S.node, S.kva]));
});

test('33kV: 피더 한도를 같은 전류로 환산하면 피더가 줄고 내부망 케이블이 준다', () => {
  const a = evaluate(DEFAULT_PARAMS);
  const b = evaluate(at33());
  assert.ok(b.feeders.length < a.feeders.length, `${a.feeders.length} → ${b.feeders.length}`);
  for (const f of b.feeders) assert.ok(f.kva / 1000 <= 21.6 + 1e-9);
  assert.ok(b.feeders.some((f) => f.kva / 1000 > 15)); // 22.9kV 한도로는 못 묶던 피더
  assert.ok(b.stat.mv.cableLen < a.stat.mv.cableLen);
  assert.ok(b.stat.mv.cost < a.stat.mv.cost);
  assert.ok(b.stat.mv.lossW < a.stat.mv.lossW);
  assert.ok(b.trench.mv <= a.trench.mv + 1e-6);
  assert.equal(b.warnings.filter((w) => w.level === 'error').length, 0);
  for (const g of b.mvSegs) assert.ok(g.okAmp && g.I > 0);
  // 주요 굵기만 쓰기(기본)면 50·95·150·240·400·630㎟ 안에서 고른다
  assert.ok(b.boq.filter((x) => x.cat === 'mv').every((x) => [50, 95, 150, 240, 400, 630].includes(x.size)));
  // 가벼운 구간만 있는 방사형에서는 전압을 올려도 케이블이 더 가늘어질 수 없으므로(이미 최소 굵기),
  // 두 전압의 내부망 케이블비가 비슷해야 한다. 33kV 쪽 최소 굵기가 더 굵게 잡혀 불리해지면 안 된다.
  const ra = evaluate(withSet({ 'mv.topology': 'radial' }));
  const rb = evaluate(at33({ 'mv.topology': 'radial' }));
  assert.equal(ra.feeders.length, rb.feeders.length);
  assert.ok(Math.abs(rb.stat.mv.cost / ra.stat.mv.cost - 1) < 0.08, `방사형 내부망 케이블비 ${ra.stat.mv.cost} vs ${rb.stat.mv.cost}`);
  const all = evaluate(at33({ 'cables.mv.stdOnly': false }));
  assert.ok(all.stat.mv.cost <= b.stat.mv.cost + 1e-6);
  // 33kV 케이블은 중성선(도체의 1/3) 대신 동 차폐 16·25·35㎟ 를 갖는다
  assert.ok(near(metalKgPerM(CABLE_FAMILIES['mv33-cu'], 95).cu, (95 + 16) * 8.89e-3));
  assert.ok(near(metalKgPerM(CABLE_FAMILIES['mv33-cu'], 150).cu, (150 + 16) * 8.89e-3));
  assert.ok(near(metalKgPerM(CABLE_FAMILIES['mv33-cu'], 185).cu, (185 + 25) * 8.89e-3));
  assert.ok(near(metalKgPerM(CABLE_FAMILIES['mv33-cu'], 300).cu, (300 + 25) * 8.89e-3));
  const al = metalKgPerM(CABLE_FAMILIES['mv33-al'], 400);
  assert.ok(near(al.cu, 35 * 8.89e-3) && near(al.al, 400 * 2.7e-3));
  assert.ok(near(metalKgPerM(CABLE_FAMILIES['mv-cu'], 325).cu, ((325 * 4) / 3) * 8.89e-3)); // 22.9kV 계열은 그대로
  // 물량표의 동 중량에 차폐가 들어간다
  for (const row of b.boq.filter((x) => x.cat === 'mv')) assert.ok(near(row.cuKg, row.cableLen * metalKgPerM(CABLE_FAMILIES['mv33-cu'], row.size).cu, 1e-12));
});

test('33kV: 설비 할증과 종단접속 단가가 비용에 들어가고, 계수 재계산과 맞는다', () => {
  const p = at33();
  const r = evaluate(p);
  const e = r.params.econ;
  const base = r.stations.reduce((s, S) => s + e.stationFixed * 1e6 + S.kva * e.transformerPerKva, 0);
  assert.ok(e.equip33Pct > 0);
  assert.ok(near(r.cost.stationAll, base * (1 + e.equip33Pct / 100), 1e-12));
  assert.ok(near(r.cost.stationPremium, (base * e.equip33Pct) / 100, 1e-9));
  assert.ok(near(r.cost.total, r.cost.cable + r.cost.install + r.cost.trench + r.cost.station + r.cost.loss, 1e-12));
  assert.ok(near(summarize(r).costStationPremium, r.cost.stationPremium, 1e-12));
  // 종단접속: 구간 양 끝 × 3상 × 병렬 수, 33kV 단가로
  const termCost = (res, unit) => {
    const rows = res.boq.filter((b) => b.cat === 'mv');
    const terms = rows.reduce((s, b) => s + b.circuits * 3 * b.parallel * 2, 0);
    const len = rows.reduce((s, b) => s + b.cableLen, 0);
    const install = rows.reduce((s, b) => s + b.install, 0);
    assert.ok(terms > 0);
    assert.ok(near(install, len * res.params.econ.install.mvPerM + terms * unit, 1e-12));
  };
  termCost(r, e.install.mvTerm33);
  const r22 = evaluate(DEFAULT_PARAMS);
  termCost(r22, r22.params.econ.install.mvTerm);
  assert.notEqual(e.install.mvTerm33, e.install.mvTerm);
  // 22.9kV 에는 할증이 없고, 33kV 도 할증을 0 으로 하면 설비비가 같다(수배전반 구성이 같으므로)
  assert.equal(r22.cost.stationPremium, 0);
  assert.equal(r22.cost.model.hv, false);
  const r0 = evaluate(setPath(clone(p), 'econ.equip33Pct', 0));
  assert.ok(near(r0.cost.stationAll, r22.cost.stationAll, 1e-12));
  assert.equal(r0.cost.stationPremium, 0);
  // 설비비를 총비용에서 빼면 할증도 빠진다
  const off = evaluate(setPath(clone(p), 'econ.includeStation', false));
  assert.equal(off.cost.station, 0);
  assert.equal(summarize(off).costStationPremium, 0);
  // 계수로 다시 구한 비용
  assert.equal(r.cost.model.hv, true);
  const c = recost(r.cost.model, e);
  assert.ok(near(c.station, r.cost.station, 1e-12));
  assert.ok(near(c.install, r.cost.install, 1e-12));
  assert.ok(near(c.total, r.cost.total, 2e-4));
  const r2 = evaluate(setPath(setPath(clone(p), 'econ.equip33Pct', 27), 'econ.stationFixed', 140));
  assert.ok(near(recost(r.cost.model, r2.params.econ).total, r2.cost.total, 2e-4));
  assert.ok(near(recost(r22.cost.model, r2.params.econ).station, r22.stations.reduce((s, S) => s + 140e6 + S.kva * e.transformerPerKva, 0), 1e-12)); // 22.9kV 안은 할증과 무관
});

test('33kV: 최적화에 전압을 넣으면 두 전압을 함께 견주고, 할증 손익분기를 찾는다', async () => {
  const cache = {};
  const res = await optimizeDesign(DEFAULT_PARAMS, { stations: [16, 20], voltage: [22.9, 33], mvFamily: ['mv-cu', 'mv-al'] }, { objective: 'total' }, cache);
  assert.equal(res.runs.length, 8);
  assert.deepEqual(res.dims.map((d) => d.id), ['stations', 'voltage', 'mvFamily']);
  assert.deepEqual(res.dims[1].names, { 22.9: '22.9kV', 33: '33kV' });
  for (const r of res.runs) {
    const kv = r.choice.voltage;
    assert.equal(r.summary.mvKv, kv);
    assert.equal(r.summary.costModel.hv, kv === 33);
    assert.equal(r.params.mv.feederMaxMva, kv === 33 ? 21.6 : 15);
    // 도체 선택지는 재질만 뜻하고, 계열은 전압 등급을 따른다
    const fam = CABLE_FAMILIES[normalizeParams(r.params).cables.mv.family];
    assert.equal(fam.kvClass, kv === 33 ? '33' : '22.9');
    assert.equal(fam.material, r.choice.mvFamily === 'mv-al' ? 'Al' : 'Cu');
    assert.ok(r.feasible);
  }
  const eff = res.effects.find((x) => x.id === 'voltage');
  assert.ok(eff && eff.levels.length === 2 && eff.levels.every((l) => l.best !== null));

  const econ = normalizeParams(DEFAULT_PARAMS).econ;
  const sens = sensitivity(res, econ);
  const row = sens.rows.find((x) => x.id === 'equip33');
  assert.ok(row, '33kV 설비 할증 행');
  assert.equal(row.base, econ.equip33Pct);
  assert.equal(row.lo, 0);
  assert.equal(row.hi, 10);
  // 닫힌 식으로 구한 손익분기와 견준다: 22.9kV 최선 = 33kV 최선(할증 q%)
  const totalAt = (i, pct) => recost(res.runs[i].summary.costModel, { ...econ, equip33Pct: pct }).total;
  const idx = res.runs.map((_, i) => i);
  const best22 = Math.min(...idx.filter((i) => res.runs[i].choice.voltage === 22.9).map((i) => totalAt(i, 0)));
  const best33 = (pct) => Math.min(...idx.filter((i) => res.runs[i].choice.voltage === 33).map((i) => totalAt(i, pct)));
  assert.ok(best33(0) < best22, '할증이 없으면 33kV 가 싸야 한다(케이블·손실만 줄어드므로)');
  let lo = 0;
  let hi = 300;
  for (let t = 0; t < 60; t++) {
    const mid = (lo + hi) / 2;
    if (best33(mid) < best22) lo = mid;
    else hi = mid;
  }
  const even = (lo + hi) / 2;
  const baseIs33 = res.runs[sens.baseRun].choice.voltage === 33;
  const flip = baseIs33 ? row.high : row.low;
  assert.equal(baseIs33, econ.equip33Pct < even);
  assert.ok(flip, `손익분기 ${even.toFixed(2)}% 가 범위 0~${econ.equip33Pct * 10}% 안에 있으므로 찾아야 한다`);
  assert.ok(Math.abs(flip.value - even) < 0.01, `${flip.value} vs ${even}`);
  assert.ok(flip.changed.some((c) => c.label === '내부망 전압'));
  assert.equal(baseIs33 ? row.low : row.high, null); // 반대쪽으로는 바뀌지 않는다

  // 전압을 하나만 보면 할증은 순위와 무관하므로 행이 없다
  const only22 = await optimizeDesign(DEFAULT_PARAMS, { stations: [16, 20], mvFamily: ['mv-cu', 'mv-al'] }, { objective: 'total' }, cache);
  assert.equal(sensitivity(only22, econ).rows.find((x) => x.id === 'equip33'), undefined);
  const only33 = await optimizeDesign(at33(), { stations: [16, 20], mvFamily: ['mv-cu', 'mv-al'] }, { objective: 'total' }, cache);
  assert.ok(only33.runs.every((r) => r.summary.costModel.hv));
  assert.equal(sensitivity(only33, normalizeParams(at33()).econ).rows.find((x) => x.id === 'equip33'), undefined);

  // 스윕에서도 전압을 나눠 볼 수 있다(화면의 ‘나눠 보기’와 같은 방식)
  const sw = await runSweep(DEFAULT_PARAMS, { path: 'station.count', values: [16, 20] }, { apply: (q, v) => setMvVoltage(q, v), values: [22.9, 33] }, cache);
  assert.equal(sw.rows.length, 4);
  assert.deepEqual(sw.rows.map((x) => x.summary.mvKv), [22.9, 22.9, 33, 33]);
  assert.ok(sw.rows[2].summary.costMv < sw.rows[0].summary.costMv);
});
