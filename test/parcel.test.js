// 필지(경지정리 구획)로 나눈 배치: 단위 발전소 하나가 필지 하나에 놓이는지, 필지 사이 간격과 빠진 필지가 뜻대로 되는지
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_PARAMS, applyHostDesign, clone, evaluate, hostExport, normalizeParams, optimizeDesign, parcelMode, parcelSpec, runSweep, tableDims } from '../src/engine/index.js';
import { buildNetwork } from '../src/engine/devices.js';
import { buildLayout } from '../src/engine/layout.js';

const BASE = { moduleW: 640, moduleL: 2.382, moduleWd: 1.134, modulesPerString: 26, modulesPerTable: 52, inverterType: 'string', inverterKw: 300, dcAcRatio: 1, combinerStrings: 24, gcr: 0.4, tilt: 20, stationMva: 6.6 };
const STRING_KWP = (26 * 640) / 1000; // 16.64

/** 발전소 N 개 × 발전소마다 스트링 strU 개 × 인버터 invU 대인 단지 */
function split(N, strU = 60, invU = 3, patch = {}) {
  const p = clone(DEFAULT_PARAMS);
  applyHostDesign(p, { ...BASE, dcMWp: (N * strU * STRING_KWP) / 1000, inverters: N * invU, plants: N }, { seedStations: true });
  Object.assign(p.layout, patch);
  return p;
}
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

test('필지: 발전소 하나가 필지 하나에 놓이고 수배전반은 그 필지의 기기만 받는다', () => {
  const N = 24;
  const p = split(N);
  assert.ok(parcelMode(p));
  const r = evaluate(p);
  assert.equal(r.site.parcels.length, N);
  assert.equal(r.stations.length, N);
  assert.equal(r.totals.nStrings, N * 60);
  assert.equal(r.devices.length, N * 3);
  // 수배전반마다 한 필지의 기기 세 대
  for (const S of r.stations) {
    assert.equal(S.devs.length, 3);
    assert.equal(new Set(S.devs.map((i) => r.devices[i].cell)).size, 1);
  }
  // 필지마다 다른 수배전반
  assert.equal(new Set(r.site.parcels.map((c) => c.station)).size, N);
  // 구조물은 제 필지 안(경계 이격 안쪽)에 있다
  const sp = r.site.parcel;
  const byId = new Map(r.site.parcels.map((c) => [c.id, c]));
  const hd = r.dims.tableDepth / 2;
  r.tables.forEach((T, t) => {
    const c = byId.get(r.devices[r.tableDev[t]].cell);
    assert.ok(T.x0 >= c.x0 + sp.margin - 1e-6 && T.x1 <= c.x1 - sp.margin + 1e-6, '구조물이 필지 가로 안에 있음');
    assert.ok(T.y - hd >= c.y0 + sp.margin - 1e-6 && T.y + hd <= c.y1 - sp.margin + 1e-6, '구조물이 필지 세로 안에 있음');
  });
  assert.equal(r.warnings.filter((w) => w.level === 'error').length, 0);
});

test('필지: 크기를 정하지 않으면 가로 약 100 m, 세로 150 m 이하로 잡는다', () => {
  for (const [N, strU, invU] of [[20, 60, 3], [10, 120, 6], [8, 180, 9]]) {
    const p = normalizeParams(split(N, strU, invU));
    const d = tableDims(p);
    const sp = parcelSpec(p, d);
    assert.equal(sp.need, strU / 2);
    assert.ok(sp.cap >= sp.need, `필지에 구조물이 다 들어감 (${N}개 × ${strU}스트링)`);
    assert.ok(sp.rows * p.layout.rowPitch <= 150 + 1e-9, `세로 ${sp.rows * p.layout.rowPitch} m ≤ 150 m`);
    assert.ok(sp.w >= 90, `가로 ${sp.w} m`);
    assert.ok(near(sp.w, sp.cols * d.tableLen + (sp.cols - 1) * p.layout.tableGap + 2 * sp.margin));
    assert.ok(near(sp.h, sp.rows * p.layout.rowPitch + 2 * sp.margin));
  }
  // 크기를 정해 주면 그대로 쓰고, 모자라면 알린다
  const p = split(20, 60, 3, { parcelTables: 5, parcelRows: 6 });
  const r = evaluate(p);
  assert.equal(r.site.parcel.cols, 5);
  assert.equal(r.site.parcel.rows, 6);
  const small = evaluate(split(20, 60, 3, { parcelTables: 3, parcelRows: 8 }));
  assert.ok(small.warnings.some((w) => /필지 하나에 구조물 30개가 필요한데/.test(w.text)));
  assert.equal(small.totals.nStrings, 20 * 24 * 2);
});

test('필지: 사이 간격은 둑·농로·배수로 폭 그대로이고, 농로와 배수로가 번갈아 온다', () => {
  for (const dir of ['ew', 'ns']) {
    const p = split(30, 60, 3, { parcelRoads: dir, bundWidth: 1.5, farmRoadWidth: 9, drainWidth: 5, parcelMargin: 2.5 });
    const r = evaluate(p);
    const sp = r.site.parcel;
    assert.ok(near(sp.margin, 2.5) && near(sp.bund, 1.5) && near(sp.road, 9) && near(sp.drain, 5));
    const at = new Map(r.site.parcels.map((c) => [`${c.k},${c.j}`, c]));
    let checked = 0;
    for (const c of r.site.parcels) {
      const e = at.get(`${c.k + 1},${c.j}`); // 동쪽 이웃
      const n = at.get(`${c.k},${c.j + 1}`); // 북쪽 이웃
      const strip = (i) => (i % 2 === 1 ? 9 : 5); // 첫 틈은 농로, 그다음은 배수로
      if (e) {
        assert.ok(near(e.x0 - c.x1, dir === 'ns' ? strip(c.k + 1) : 1.5), `${dir}: 동서 이웃 간격`);
        checked++;
      }
      if (n) {
        assert.ok(near(n.y0 - c.y1, dir === 'ns' ? 1.5 : strip(c.j + 1)), `${dir}: 남북 이웃 간격`);
        checked++;
      }
    }
    assert.ok(checked > 30);
    // 구조물 끝에서 이웃 필지 구조물 끝까지: 동서로는 경계 이격 × 2 + 틈, 남북으로는 거기에 행 사이 띄움(행 간격 − 구조물 깊이)이 더해진다
    assert.ok(near(sp.rowGap, p.layout.rowPitch - r.dims.tableDepth) && sp.rowGap > 0);
    const hd = r.dims.tableDepth / 2;
    const box = new Map(); // 필지마다 구조물이 차지한 범위
    r.tables.forEach((T, t) => {
      const id = r.devices[r.tableDev[t]].cell;
      const b = box.get(id) || { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
      b.x0 = Math.min(b.x0, T.x0);
      b.x1 = Math.max(b.x1, T.x1);
      b.y0 = Math.min(b.y0, T.y - hd);
      b.y1 = Math.max(b.y1, T.y + hd);
      box.set(id, b);
    });
    const here = box.get(at.get('0,0').id);
    const east = box.get(at.get('1,0').id);
    const north = box.get(at.get('0,1').id);
    assert.ok(near(east.x0 - here.x1, 2 * 2.5 + (dir === 'ns' ? 9 : 1.5)), `${dir}: 동쪽 이웃 구조물까지 ${east.x0 - here.x1}`);
    assert.ok(near(north.y0 - here.y1, 2 * 2.5 + (dir === 'ns' ? 1.5 : 9) + sp.rowGap), `${dir}: 북쪽 이웃 구조물까지 ${north.y0 - here.y1}`);
    // 틈 목록: 방향과 종류
    const kindsV = new Set(r.site.stripsV.map((g) => g.kind));
    const kindsH = new Set(r.site.stripsH.map((g) => g.kind));
    if (dir === 'ew') {
      assert.deepEqual([...kindsV], ['bund']);
      assert.ok(kindsH.has('road') && !kindsH.has('bund'));
    } else {
      assert.deepEqual([...kindsH], ['bund']);
      assert.ok(kindsV.has('road') && kindsV.has('drain'));
    }
    // 부지면적은 필지 면적의 합
    assert.ok(near(r.site.area, 30 * sp.w * sp.h, 1e-6));
    assert.equal(r.warnings.filter((w) => w.level === 'error').length, 0);
  }
});

test('필지: 맨 바깥 줄 너머에도 농로·배수로가 있고, 길이는 발전소가 놓인 필지에 맞닿은 구간만 센다', () => {
  // 5 × 3: 남쪽부터 배수로 | 1째 줄 | 농로 | 2째 줄 | 배수로 | 3째 줄 | 농로
  const r = evaluate(split(15, 60, 3, { parcelCols: 5 }));
  const sp = r.site.parcel;
  assert.deepEqual(r.site.stripsH.map((g) => g.kind), ['drain', 'road', 'drain', 'road']);
  assert.deepEqual(r.site.stripsH.map((g) => !!g.edge), [true, false, false, true]);
  assert.equal(r.site.stripsV.length, 6);
  assert.ok(r.site.stripsV.every((g) => g.kind === 'bund') && r.site.stripsV[0].edge && r.site.stripsV[5].edge && !r.site.stripsV[1].edge);
  // 바깥 틈의 가운데 선이 부지 테두리(케이블이 돌아가는 외곽 길)
  const bb = r.site.bbox;
  assert.ok(near(r.site.stripsH[0].at, bb.minY) && near(r.site.stripsH[3].at, bb.maxY));
  assert.ok(near(r.site.parcels[0].y0 - bb.minY, sp.drain / 2) && near(r.site.parcels[0].x0 - bb.minX, 0.5));
  const rowLen = 5 * sp.w + 4 * sp.bund;
  assert.ok(near(r.site.stripLen.road, 2 * rowLen, 1e-6));
  assert.ok(near(r.site.stripLen.drain, 2 * rowLen, 1e-6));
  assert.ok(near(r.site.stripLen.bund, 6 * (3 * sp.h + sp.road + sp.drain), 1e-6));
  // 내부망이 지나는 길은 필지 사이의 틈만(바깥 것은 테두리가 맡는다)
  assert.equal(r.site.roadsH.length, 2);
  assert.equal(r.site.roadsV.length, 4);

  // 한 줄뿐이어도 남쪽 배수로와 북쪽 농로가 있다
  const one = evaluate(split(4, 60, 3, { parcelCols: 4 }));
  assert.deepEqual(one.site.stripsH.map((g) => g.kind), ['drain', 'road']);
  assert.ok(near(one.site.stripLen.road, 4 * sp.w + 3 * sp.bund, 1e-6) && near(one.site.stripLen.drain, one.site.stripLen.road, 1e-6));
  assert.ok(near(hostExport(one).site.roadGridM, one.site.stripLen.road));

  // 마지막 줄이 덜 차면 그 줄 너머의 길은 놓인 필지 앞까지만 센다: 5 × 3 자리에 11개(셋째 줄에 1개)
  const part = evaluate(split(11, 60, 3, { parcelCols: 5 }));
  assert.equal(part.site.empties.length, 4);
  assert.ok(near(part.site.stripLen.road, rowLen + sp.w, 1e-6), '농로: 1·2째 줄 사이 + 셋째 줄 북쪽은 필지 하나 앞만');
  assert.ok(near(part.site.stripLen.drain, 2 * rowLen, 1e-6));
  // 빠진 필지만 낀 구간은 세지 않는다: 2 × 1 에서 첫 자리를 빼면 둘째 자리와 그다음 줄 첫 자리에 놓인다
  const gone = evaluate(split(2, 60, 3, { parcelCols: 2, parcelSkip: [[0, 0]] }));
  assert.deepEqual(gone.site.parcels.map((c) => [c.k, c.j]), [[1, 0], [0, 1]]);
  assert.ok(near(gone.site.stripLen.road, 2 * sp.w + sp.bund, 1e-6), '두 필지가 마주 보는 농로 한 줄');
  assert.ok(near(gone.site.stripLen.drain, 2 * sp.w, 1e-6), '남쪽 배수로는 (1,0) 앞, 북쪽 배수로는 (0,1) 앞');
});

test('필지: 발전소의 스트링 수가 구조물 단위로 떨어지지 않아도 스트링 수는 그대로다', () => {
  const N = 12;
  const p = split(N, 59, 3); // 구조물 30개 가운데 마지막 하나에는 스트링 하나만
  const r = evaluate(p);
  assert.equal(r.totals.nStrings, N * 59);
  assert.ok(near(r.totals.dcKwp, N * 59 * STRING_KWP, 1e-6));
  assert.equal(r.totals.nTables, N * 30);
  assert.equal(r.devices.reduce((a, d) => a + d.strings, 0), N * 59);
  for (const S of r.stations) assert.equal(S.strings, 59);
  // 덜 찬 구조물은 필지마다 하나이고 길이가 절반쯤이다
  const part = r.tables.filter((T) => T.n === 1);
  assert.equal(part.length, N);
  for (const T of part) assert.ok(T.x1 - T.x0 < r.dims.tableLen * 0.55 && T.x1 - T.x0 > r.dims.tableLen * 0.45);
  const x = hostExport(r);
  assert.equal(x.counts.strings, N * 59);
  assert.ok(Math.abs(x.capacity.dcKwp - x.capacity.targetKwp) < 0.5, '모듈 용량이 견적기가 준 값과 같음');
});

test('필지: 빠진 필지는 비워 두고 그만큼 다음 자리에 놓는다', () => {
  const N = 20;
  const full = evaluate(split(N, 60, 3, { parcelCols: 5 }));
  assert.deepEqual(full.site.grid, { cols: 5, rows: 4 });
  assert.equal(full.site.skipped.length, 0);
  assert.equal(full.site.empties.length, 0);

  const p = split(N, 60, 3, { parcelCols: 5, parcelSkip: [[1, 1], [2, 1], [4, 3], [1, 1], [9, 9]] });
  const r = evaluate(p);
  assert.equal(r.site.parcels.length, N, '발전소 수는 그대로');
  assert.equal(r.totals.nStrings, N * 60);
  assert.equal(r.stations.length, N);
  assert.deepEqual(r.site.grid, { cols: 5, rows: 5 }, '빠진 만큼 줄이 늘어남');
  assert.deepEqual(r.site.skipped.map((c) => [c.k, c.j]).sort(), [[1, 1], [2, 1], [4, 3]], '겹쳐 적은 자리와 격자 밖 자리는 세지 않음');
  assert.equal(r.site.empties.length, 2);
  // 빠진 자리에는 구조물이 없다
  for (const c of r.site.skipped) {
    assert.ok(!r.tables.some((T) => T.x1 > c.x0 && T.x0 < c.x1 && T.y > c.y0 && T.y < c.y1), '빠진 필지에 구조물 없음');
    assert.ok(!r.site.parcels.some((q) => q.k === c.k && q.j === c.j));
  }
  // 부지면적은 그대로(필지 수가 같으므로), 울타리는 이웃이 줄어 조금 는다
  assert.ok(near(r.site.area, full.site.area, 1e-6));
  assert.ok(r.site.fence > full.site.fence);
  assert.equal(r.warnings.filter((w) => w.level === 'error').length, 0);
  for (const S of r.stations) assert.equal(new Set(S.devs.map((i) => r.devices[i].cell)).size, 1);
  // 정리된 목록
  assert.deepEqual(normalizeParams(p).layout.parcelSkip, [[1, 1], [2, 1], [4, 3], [9, 9]]);
});

test('필지: 빠진 필지 둘 사이의 둑으로는 케이블이 지나지 않고, 한쪽이라도 발전소가 놓인 필지면 지난다', () => {
  for (const dir of ['ew', 'ns']) {
    // 둑을 사이에 두고 나란히 빠진 두 필지 (6칸 × 5줄 = 30자리에 발전소 28개: 남는 자리 없음)
    const skip = dir === 'ew' ? [[2, 1], [3, 1]] : [[1, 2], [1, 3]];
    const p = split(28, 60, 3, { parcelRoads: dir, parcelCols: 6, parcelSkip: skip });
    const lay = buildLayout(p);
    assert.equal(lay.empties.length, 0);
    const a = lay.skipped.find((c) => c.k === skip[0][0] && c.j === skip[0][1]);
    const b = lay.skipped.find((c) => c.k === skip[1][0] && c.j === skip[1][1]);
    assert.ok(a && b);
    const mid = dir === 'ew' ? (a.x1 + b.x0) / 2 : (a.y1 + b.y0) / 2; // 두 필지 사이 둑의 가운데 선
    // (u0, v0)-(u1, v1) 이 그 둑 위에서 두 필지 사이를 지나는가
    const between = (x0, y0, x1, y1) =>
      dir === 'ew'
        ? near(x0, mid, 1e-3) && near(x1, mid, 1e-3) && Math.min(y0, y1) < a.y1 - 1e-3 && Math.max(y0, y1) > a.y0 + 1e-3
        : near(y0, mid, 1e-3) && near(y1, mid, 1e-3) && Math.min(x0, x1) < a.x1 - 1e-3 && Math.max(x0, x1) > a.x0 + 1e-3;
    // 끊는 구간은 그 둑 한 줄, 가로지르는 농로·배수로의 가운데 선에서 다음 가운데 선까지
    const cuts = (dir === 'ew' ? lay.roadCutsV : lay.roadCutsH).flat();
    assert.equal(cuts.length, 1);
    assert.equal((dir === 'ew' ? lay.roadCutsH : lay.roadCutsV).flat().length, 0);
    const cross = (dir === 'ew' ? lay.stripsH : lay.stripsV).filter((g) => !g.edge).map((g) => g.at);
    assert.ok(cross.some((v) => near(v, cuts[0][0])) && cross.some((v) => near(v, cuts[0][1])));
    assert.ok(cuts[0][0] < (dir === 'ew' ? a.y0 : a.x0) && cuts[0][1] > (dir === 'ew' ? a.y1 : a.x1));

    // 도로망: 그 구간에는 선이 없고, 끊긴 끝은 가로지르는 선에 이어져 모든 노드가 한 덩어리다
    const net = buildNetwork(lay);
    for (const L of net.lines) assert.ok(!between(L.ax, L.ay, L.bx, L.by), `${dir}: 빠진 필지 사이에 선이 남아 있음`);
    const { dist } = net.dijkstra(0);
    assert.ok(Array.from(dist).every((v) => Number.isFinite(v)), `${dir}: 끊긴 노드가 있음`);
    // 끊긴 둑의 양 끝(가로지르는 선과 만나는 자리)에서 둑을 따라 이어 가는 길은 그대로 있다
    const ends = dir === 'ew' ? [[mid, cuts[0][0]], [mid, cuts[0][1]]] : [[cuts[0][0], mid], [cuts[0][1], mid]];
    for (const [x, y] of ends) {
      const hits = net.lines.filter((L) => (dir === 'ew' ? L.kind === 'v' && near(L.ax, x, 1e-3) && (near(L.ay, y, 1e-3) || near(L.by, y, 1e-3)) : L.kind === 'h' && near(L.ay, y, 1e-3) && (near(L.ax, x, 1e-3) || near(L.bx, x, 1e-3))));
      assert.equal(hits.length, 1, `${dir}: 끊긴 끝에 이어지는 둑 선`);
    }

    // 계산 결과: 내부망·저압 어느 경로도 그 사이를 지나지 않고, 수배전반은 모두 이어진다
    const r = evaluate(p);
    assert.equal(r.warnings.filter((w) => w.level === 'error').length, 0);
    assert.equal(r.stations.length, 28);
    let n = 0;
    for (const g of r.mvSegs) {
      assert.ok(Number.isFinite(g.route) && g.route > 0);
      for (let q = 2; q < g.pts.length; q += 2, n++) assert.ok(!between(g.pts[q - 2], g.pts[q - 1], g.pts[q], g.pts[q + 1]), `${dir}: 내부망이 빠진 필지 사이를 지남`);
    }
    assert.ok(n > 30);
    assert.equal(r.feeders.reduce((sum, f) => sum + f.stations.length, 0), 28);

    // 빼지 않았을 때와 견주어 수배전반 28기를 잇는 내부망 길이가 터무니없이 늘지 않는다(돌아가는 만큼만 는다)
    const r0 = evaluate(split(28, 60, 3, { parcelRoads: dir, parcelCols: 6 }));
    const mv = (x) => x.mvSegs.reduce((sum, g) => sum + g.route, 0);
    assert.ok(mv(r) < mv(r0) * 1.5, `${dir}: 내부망 ${mv(r0).toFixed(0)} → ${mv(r).toFixed(0)} m`);
  }
  // 하나만 빠졌으면 양옆 둑은 이웃 필지 쪽으로 지날 수 있으므로 끊지 않는다
  const one = buildLayout(split(29, 60, 3, { parcelCols: 6, parcelSkip: [[2, 1]] }));
  assert.equal(one.skipped.length + one.empties.length, 1);
  assert.equal(one.roadCutsV.flat().length + one.roadCutsH.flat().length, 0);
  // 빠진 필지가 없으면 끊는 구간도 없다. 줄 끝에 남는 자리 둘이 나란하면 그 사이는 끊는다
  const none = buildLayout(split(30, 60, 3, { parcelCols: 6 }));
  assert.equal(none.roadCutsV.flat().length + none.roadCutsH.flat().length, 0);
  const tail = buildLayout(split(28, 60, 3, { parcelCols: 6 })); // 5줄 × 6칸 가운데 28개: 마지막 줄 끝 두 자리가 남는다
  assert.equal(tail.empties.length, 2);
  assert.equal(tail.roadCutsV.flat().length, 1);
});

test('필지: 울타리는 둑으로만 나뉜 이웃끼리 묶어, 농로·배수로로 갈린 묶음마다 두른다', () => {
  const r = evaluate(split(6, 60, 3, { parcelCols: 3 })); // 3 × 2: 줄마다 세 필지가 한 묶음
  const sp = r.site.parcel;
  assert.ok(near(r.site.fence, 2 * 2 * (3 * sp.w + 2 * sp.bund + sp.h), 1e-6));
  // 농로가 남북이면 위아래로 이웃한 두 필지가 한 묶음(세 묶음)
  const ns = evaluate(split(6, 60, 3, { parcelCols: 3, parcelRoads: 'ns' }));
  assert.ok(near(ns.site.fence, 3 * 2 * (sp.w + 2 * sp.h + sp.bund), 1e-6));
  // 가운데 필지가 빠지면 그 줄의 묶음이 둘로 갈린다: 1 + 1 필지, 밀려난 한 필지는 셋째 줄에 혼자
  const gap = evaluate(split(6, 60, 3, { parcelCols: 3, parcelSkip: [[1, 0]] }));
  assert.ok(near(gap.site.fence, 2 * 2 * (sp.w + sp.h) + 2 * (3 * sp.w + 2 * sp.bund + sp.h) + 2 * (sp.w + sp.h), 1e-6));
});

test('필지: 내보내는 값에 필지 정보가 실린다', () => {
  const r = evaluate(split(20, 60, 3, { parcelCols: 5, parcelSkip: [[2, 2]] }));
  const x = hostExport(r);
  const sp = r.site.parcel;
  assert.equal(x.site.parcels, 20);
  assert.equal(x.site.parcelsSkipped, 1);
  assert.ok(near(x.site.parcelW, sp.w) && near(x.site.parcelH, sp.h));
  assert.equal(x.site.parcelTables, 30);
  assert.ok(near(x.site.areaM2, 20 * sp.w * sp.h, 1e-6), '부지면적 = 필지 면적의 합');
  assert.ok(near(x.site.fenceM, r.site.fence));
  assert.ok(near(x.site.roadGridM, r.site.stripLen.road) && near(x.site.bundM, r.site.stripLen.bund) && near(x.site.drainM, r.site.stripLen.drain));
  assert.ok(x.site.roadGridM > 0 && x.site.bundM > 0 && x.site.drainM > 0);
  assert.ok(near(x.site.roadWidth, 8) && near(x.site.bundWidth, 1) && near(x.site.drainWidth, 4) && near(x.site.parcelMargin, 3));
  assert.ok(x.site.arrayM2 < x.site.areaM2);
  assert.equal(x.station.plants, 20);
  assert.equal(x.station.devMin, 3);
  assert.equal(x.station.devMax, 3);
});

test('필지: 끄거나 부지를 직접 그리면 예전처럼 격자 도로로 배치한다', () => {
  const off = split(20, 60, 3, { parcel: false });
  assert.ok(!parcelMode(off));
  const r = evaluate(off);
  assert.equal(r.site.parcels, null);
  assert.equal(r.stations.length, 20);
  const x = hostExport(r);
  assert.equal(x.site.parcels, 0);
  assert.equal(x.site.fenceM, 0);
  assert.equal(x.site.bundM, 0);
  assert.ok(near(x.site.roadWidth, off.layout.roadWidth));

  const poly = split(20);
  Object.assign(poly.site, { mode: 'polygon', polygon: [[0, 0], [900, 0], [900, 500], [0, 500]] });
  assert.ok(!parcelMode(poly));
  assert.equal(evaluate(poly).site.parcels, null);

  // 한 발전소(나누지 않은 단지)는 필지와 상관없다
  const one = clone(DEFAULT_PARAMS);
  assert.ok(!parcelMode(one));
  assert.equal(evaluate(one).site.parcels, null);
});

test('필지: 인버터 배치 방식과 센트럴 인버터에서도 계산된다', () => {
  for (const placement of ['center', 'roadside', 'auto', 'station']) {
    const p = split(12);
    p.inverter.placement = placement;
    const r = evaluate(p);
    assert.equal(r.stations.length, 12, placement);
    assert.equal(r.totals.nStrings, 12 * 60, placement);
    assert.equal(r.warnings.filter((w) => w.level === 'error').length, 0, placement);
  }
  const c = clone(DEFAULT_PARAMS);
  applyHostDesign(c, { ...BASE, inverterType: 'central', inverterKw: 1000, dcMWp: (12 * 60 * STRING_KWP) / 1000, inverters: 0, plants: 12 }, { seedStations: true });
  const r = evaluate(c);
  assert.equal(r.site.parcels.length, 12);
  assert.equal(r.stations.length, 12);
  assert.equal(r.totals.nStrings, 12 * 60);
  for (const S of r.stations) assert.equal(new Set(S.devs.map((i) => r.devices[i].cell)).size, 1);
});

test('필지: 자동 최적화와 스윕도 필지 배치로 계산된다', async () => {
  const base = split(12, 60, 3, { parcelCols: 4 });
  const res = await optimizeDesign(base, { placement: ['center', 'roadside'], mvFamily: ['mv-cu', 'mv-al'], sizing: ['min', 'econ'] }, { objective: 'total' }, {});
  assert.equal(res.runs.length, 8);
  for (const run of res.runs) {
    assert.equal(run.summary.nStations, 12);
    assert.ok(run.feasible, JSON.stringify(run.choice) + ' ' + run.reasons.join());
    assert.ok(parcelMode(run.params));
  }
  // 농로 폭을 바꿔 가며 계산해도 발전소 수와 부지면적(필지 면적의 합)은 그대로이고, 필지 사이만 벌어진다
  const sw = await runSweep(base, { path: 'layout.farmRoadWidth', values: [4, 8, 16] }, null, {}, () => {});
  assert.equal(sw.rows.length, 3);
  assert.ok(sw.rows.every((row) => row.summary.nStations === 12 && Number.isFinite(row.summary.kmMv) && row.summary.errors === 0));
  const wide = (w) => evaluate({ ...base, layout: { ...base.layout, farmRoadWidth: w } });
  const [n4, n16] = [wide(4), wide(16)];
  assert.ok(near(n4.site.area, n16.site.area, 1e-9));
  // 3줄(배수로 | 필지 | 농로 | 필지 | 배수로 | 필지 | 농로): 농로 하나는 필지 사이, 하나는 바깥(절반만 테두리 안)
  assert.ok(near(n16.site.bbox.maxY - n4.site.bbox.maxY, 12 + 6, 1e-9));
});

test('필지: 예전에 저장한 상태(필지 항목이 없음)는 기본값으로 채워진다', () => {
  const old = split(10);
  for (const k of ['parcel', 'parcelTables', 'parcelRows', 'parcelMargin', 'bundWidth', 'farmRoadWidth', 'drainWidth', 'parcelRoads', 'parcelCols', 'parcelSkip']) delete old.layout[k];
  const p = normalizeParams(old);
  assert.equal(p.layout.parcel, true);
  assert.deepEqual([p.layout.parcelMargin, p.layout.bundWidth, p.layout.farmRoadWidth, p.layout.drainWidth, p.layout.parcelCols, p.layout.parcelRoads], [3, 1, 8, 4, 0, 'ew']);
  assert.deepEqual(p.layout.parcelSkip, []);
  assert.equal(evaluate(old).site.parcels.length, 10);
  // 이상한 값은 걸러진다
  const bad = normalizeParams({ ...old, layout: { ...old.layout, parcelSkip: [[1, 'x'], [2.4, 1], null, [-1, 0], [3, 2], [3, 2]], bundWidth: -5, farmRoadWidth: 999, parcelRoads: 'zz' } });
  assert.ok(bad.layout.bundWidth >= 0 && bad.layout.farmRoadWidth <= 40 && bad.layout.parcelRoads === 'ew');
  assert.ok(bad.layout.parcelSkip.every((q) => Number.isInteger(q[0]) && Number.isInteger(q[1]) && q[0] >= 0 && q[1] >= 0));
  assert.ok(bad.layout.parcelSkip.some((q) => q[0] === 3 && q[1] === 2) && bad.layout.parcelSkip.filter((q) => q[0] === 3 && q[1] === 2).length === 1);
});
