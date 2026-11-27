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
  lossValuePerW,
  metalKgPerM,
  parallelFactor,
  sizeCircuit,
  unitPrice,
} from '../src/engine/cables.js';
import { DEFAULT_PARAMS, SITE_PRESETS, clone, normalizeParams, setPath } from '../src/engine/defaults.js';
import { evaluate, summarize } from '../src/engine/evaluate.js';
import { runSweep } from '../src/engine/sweep.js';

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
    assert.ok(near(lvTrench, r.trench.lv, 1e-9, 1e-6));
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
