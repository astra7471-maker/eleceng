// 떨어진 구역이 여럿인 도면 배치에서 수배전반을 나누고 대수를 고르는 부분, 인버터를 구역에 나누는 부분
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUS_MAX_A,
  DEFAULT_PARAMS,
  applyHostDesign,
  cheapestCount,
  clone,
  evaluate,
  fitStations,
  hostExport,
  keepStations,
  normalizeParams,
  registerDrawing,
  withinLimits,
} from '../src/engine/index.js';

const LEN = 26 * 1.154; // 구조물 하나 = 2단 × 26열 = 스트링 2개 (모듈 폭 1.134 m + 틈 0.02 m)
const STEP = LEN + 0.5;
const WATT = 640;

/** [왼쪽 x, 아래 y, 줄 수, 줄마다 구조물 수] 목록 → 구역이 그만큼인 도면 배치와, 그 도면으로 시나리오를 만드는 함수 */
function field(blocks) {
  const t = [];
  for (const [x0, y0, rows, cols] of blocks) {
    for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) t.push(x0 + k * STEP, y0 + r * 9, LEN, 4.5, 52, 2);
  }
  const modules = (t.length / 6) * 52;
  const key = registerDrawing({ v: 1, name: '시험 배치', t });
  assert.ok(key);
  const mw = (modules * WATT) / 1e6;
  const design = { dcMWp: mw, moduleW: WATT, modulesPerString: 26, modulesPerTable: 52, inverterType: 'string', inverterKw: 300, dcAcRatio: 1, combinerStrings: 24, inverters: Math.floor((mw * 1000) / 300), plants: 0, stationMva: 6.6, drawing: key };
  const make = (over = {}, station = {}, placement = 'roadside') => {
    const p = clone(DEFAULT_PARAMS);
    p.inverter.placement = placement;
    applyHostDesign(p, { ...design, ...over }, { seedStations: true });
    Object.assign(p.station, station);
    return p;
  };
  return { key, mw, design, make };
}
const busAmps = (p, S) => (S.kva * 1000) / (Math.sqrt(3) * p.inverter.acVoltage);

// 크기가 서로 다른 네 곳(약 2.7 · 1.3 · 0.7 · 0.4 MWp)이 400 ~ 700 m 떨어져 있다
const BLOCKS = [
  [0, 0, 16, 5],
  [700, 0, 10, 4],
  [0, 600, 7, 3],
  [650, 560, 6, 2],
];
/** 그 자리가 있는 구역의 번호 */
const blockAt = (q, blocks = BLOCKS) => blocks.findIndex(([x, y, rows, cols]) => q.x > x - 60 && q.x < x + cols * STEP + 60 && q.y > y - 60 && q.y < y + rows * 9 + 60);
const ONE = [[0, 0, 30, 6]];

test('떨어진 구역: 구역마다 한 대면 구역을 건너 물리지 않고, 크기는 구역을 따른다', () => {
  const { make } = field(BLOCKS);
  for (const placement of ['roadside', 'center', 'auto']) {
    const r = evaluate(make({}, { count: 4 }, placement));
    assert.equal(r.stations.length, 4);
    assert.equal(r.site.drawing.zones, 4);
    for (const S of r.stations) {
      const at = new Set(S.devs.map((i) => blockAt(r.devices[i])));
      assert.equal(at.size, 1, `${placement}: 한 수배전반이 구역 ${[...at]} 에 걸쳤다`);
      assert.equal(blockAt(S), [...at][0], `${placement}: 수배전반이 제 구역 밖에 있다`);
    }
    const kva = r.stations.map((S) => S.kva).sort((a, b) => b - a);
    assert.ok(kva[0] > 2 * kva[3], `${placement}: ${kva}`);
    // 바깥 프로그램에는 크기가 서로 다르다고 알린다(1기 용량을 가장 큰 값이 아니라 평균으로 잡게)
    assert.equal(hostExport(r).station.apart, true);
  }
});

test('떨어진 구역: 대수를 늘려도 저압 케이블이 도리어 길어지지 않는다', () => {
  const { make } = field(BLOCKS);
  const cache = {};
  const lv = [];
  for (let n = 1; n <= 8; n++) lv.push(evaluate(make({}, { count: n }), cache).stat.lv.circuitLen);
  // 굵기 벌점 때문에 생기는 작은 차이만 허용한다
  for (let i = 1; i < lv.length; i++) assert.ok(lv[i] <= lv[i - 1] * 1.03, `${i} → ${i + 1}대: ${Math.round(lv[i - 1])} → ${Math.round(lv[i])} m`);
  assert.ok(lv[3] < 0.35 * lv[0], `${Math.round(lv[0])} → ${Math.round(lv[3])} m`);
  // 앞의 대수에서 구한 것을 이어 쓰므로, 따로 계산한 것과 같아야 한다
  for (const n of [2, 5]) assert.equal(evaluate(make({}, { count: n }), {}).stat.lv.circuitLen, lv[n - 1]);
});

test('떨어진 구역: 평균이 한도 안이면 어느 수배전반도 저압 모선 한도를 넘지 않는다', () => {
  // 약 14 MWp 한 곳과 1 MWp 한 곳: 거리만 보면 큰 곳에 한두 대로 몰린다
  const { make } = field([
    [0, 0, 42, 10],
    [900, 0, 8, 4],
  ]);
  const cache = {};
  const p0 = make();
  const least = Math.ceil((p0.inverter.count * p0.inverter.maxKva * 1000) / (Math.sqrt(3) * p0.inverter.acVoltage) / BUS_MAX_A);
  assert.ok(least >= 2, `${least}`);
  for (let n = least; n <= least + 4; n++) {
    const p = make({}, { count: n });
    const r = evaluate(p, cache);
    const each = r.stations.map((S) => S.devs.length);
    assert.equal(each.reduce((a, b) => a + b, 0), r.devices.length);
    assert.ok(Math.min(...each) >= 1);
    const worst = Math.max(...r.stations.map((S) => busAmps(p, S)));
    const even = Math.ceil(r.devices.length / n); // 고르게 나눠도 이만큼은 물려야 한다
    assert.ok(worst <= BUS_MAX_A || Math.max(...each) === even, `${n}대: ${Math.round(worst)} A · ${each}`);
  }
});

test('떨어진 구역: 이어진 한 곳과 단위 발전소로 나눈 단지는 원래대로 고르게 나눈다', () => {
  const one = field(ONE);
  const r = evaluate(one.make({}, { count: 3 }));
  assert.equal(r.site.drawing.zones, 1);
  assert.ok(!('apart' in hostExport(r).station));
  const n = r.stations.map((S) => S.devs.length);
  const avg = r.devices.length / 3;
  assert.ok(Math.max(...n) <= Math.max(Math.ceil(avg), Math.floor(avg * 1.1)) && Math.min(...n) >= Math.floor(avg * 0.9), `${n}`);

  const { make } = field(BLOCKS);
  const q = evaluate(make({ plants: 4, inverters: 16 }));
  assert.deepEqual(q.stations.map((S) => S.devs.length), [4, 4, 4, 4]);
  assert.ok(!('apart' in hostExport(q).station));
});

test('수배전반 대수: 총비용이 가장 낮은 대수를 찾아 넣는다', () => {
  const { make, key } = field(BLOCKS);
  for (const placement of ['roadside', 'station']) {
    const cache = {};
    const all = Array.from({ length: 10 }, (_, i) => {
      const r = evaluate(make({}, { count: i + 1 }, placement), cache);
      return { n: i + 1, total: r.cost.total, ok: withinLimits(r) };
    });
    const low = all.reduce((a, b) => ((b.ok !== a.ok ? b.ok : b.total < a.total) ? b : a));
    assert.ok(low.n > 1 && low.n < 10, `${placement} ${low.n}`);
    assert.ok(all[0].total > 1.3 * low.total, `${placement}: 한 대로 두면 크게 비싸다(${Math.round(all[0].total / 1e6)} / ${Math.round(low.total / 1e6)})`);
    for (const from of [0, 1, low.n, 8]) {
      const p = make({}, {}, placement);
      assert.equal(p.station.count, 1); // 용량(약 5.1 MW)과 스테이션 용량 6.6 MVA 로 잡은 대수
      assert.equal(fitStations(p, { from }), low.n, `${placement} ${from}대에서 시작`);
      assert.equal(p.station.count, low.n);
      assert.deepEqual(p.station.fit, { key, n: low.n, was: 1 });
    }
  }
});

test('수배전반 대수: 도면마다 한 번만 잡고, 손으로 고친 대수는 건드리지 않는다', () => {
  const { make, key } = field(BLOCKS);
  const p = make();
  const n = fitStations(p);
  assert.ok(n > 1);
  assert.equal(fitStations(p), 0); // 이미 잡았다
  Object.assign(p.station, { count: 7, overrides: { 0: [10, 10] } });
  assert.equal(fitStations(p), 0);
  assert.equal(p.station.count, 7);
  assert.deepEqual(p.station.overrides, { 0: [10, 10] });
  // 저장했다가 되살려도 그대로다
  const back = normalizeParams(clone(p));
  assert.deepEqual(back.station.fit, { key, n, was: 1 });
  assert.equal(fitStations(back), 0);
  // 같은 도면을 다시 넣었다고 하면 다시 찾는다
  assert.equal(fitStations(p, { again: true }), n);
  assert.equal(p.station.count, n);
  assert.deepEqual(p.station.overrides, {});

  // 이어진 한 곳이면 대수를 건드리지 않는다
  const q = field(ONE).make({}, { count: 5 });
  assert.equal(fitStations(q), 0);
  assert.equal(q.station.count, 5);
  assert.equal(q.station.fit.n, 0);
  // 단위 발전소로 나눈 단지는 발전소 수가 곧 대수다
  const s = make({ plants: 4, inverters: 16 });
  assert.equal(fitStations(s), 0);
  assert.equal(s.station.count, 4);
  assert.equal(s.station.fit, null);
  // 도면 없이 자동 배치
  const a = clone(DEFAULT_PARAMS);
  assert.equal(fitStations(a), 0);
  assert.equal(a.station.fit, null);
});

test('수배전반 대수: 도면을 빼면 넣기 전 대수로 돌아가고, 크기가 크게 달라지면 새로 잡는다', () => {
  const { make, design } = field(BLOCKS);
  const p = make();
  const n = fitStations(p);
  const off = clone(p);
  applyHostDesign(off, { ...design, drawing: '' });
  assert.equal(off.site.mode, 'auto');
  assert.equal(off.station.count, 1);
  assert.equal(off.station.fit, null);
  // 자동 배치에서 손으로 정해 둔 대수도 도면을 넣었다 빼면 그대로다(그 사이에 같은 도면을 다시 넣거나 대수를 고쳤어도)
  const own = clone(DEFAULT_PARAMS);
  applyHostDesign(own, { ...design, drawing: '' }, { seedStations: true });
  own.station.count = 5;
  applyHostDesign(own, design);
  assert.equal(fitStations(own), n);
  own.station.count = 8;
  assert.equal(fitStations(own, { again: true }), n);
  own.station.count = 9;
  applyHostDesign(own, { ...design, drawing: '' });
  assert.equal(own.station.count, 5);
  // 용량도 함께 달라지면 스테이션 용량에서 새로 잡는다
  const far = clone(p);
  applyHostDesign(far, { ...design, dcMWp: 60, inverters: 200, drawing: '' });
  assert.equal(far.station.count, 10);
  assert.equal(far.station.fit, null);
  // 이어진 한 곳짜리 도면으로 바꿔도 마찬가지
  const one = field(ONE);
  const to = clone(p);
  applyHostDesign(to, { ...design, drawing: one.key });
  assert.equal(fitStations(to), 0);
  assert.equal(to.station.count, 1);
  // 거꾸로 이어진 한 곳에서 떨어진 도면으로 바꾸면 용량이 그대로여도 찾는다
  const from = one.make({ dcMWp: design.dcMWp, inverters: design.inverters }, { count: 5 });
  assert.equal(fitStations(from), 0);
  applyHostDesign(from, design);
  assert.equal(fitStations(from), n);

  // 같은 도면이어도 인버터 대수가 크게 달라지면 다시 찾고, 손으로 고친 대수면 그대로 둔다
  const more = clone(p);
  applyHostDesign(more, { ...design, inverters: design.inverters * 2 });
  assert.equal(more.station.fit, null);
  assert.ok(fitStations(more) > 0);
  const mine = clone(p);
  mine.station.count = n + 2;
  applyHostDesign(mine, { ...design, inverters: design.inverters * 2 });
  assert.equal(fitStations(mine), 0);
  assert.equal(mine.station.count, n + 2);
  // 조금 달라진 것으로는 다시 찾지 않는다
  const bit = clone(p);
  applyHostDesign(bit, { ...design, inverters: design.inverters + 1, slack: 1.1 });
  assert.equal(fitStations(bit), 0);
  assert.equal(bit.station.count, n);
  // 그 도면을 아직 받지 못했을 뿐이면(자동 배치로 잠깐 계산한다) 잡아 둔 것을 지운 것으로 보지 않는다
  const wait = normalizeParams({ ...clone(p), site: { ...clone(p.site), drawing: 'd00000000' }, station: { ...clone(p.station), count: 7, fit: { key: 'd00000000', n, was: 1 } } });
  applyHostDesign(wait, { ...design, drawing: 'd00000000' });
  assert.equal(wait.site.mode, 'auto');
  assert.equal(wait.station.count, 7);
  assert.deepEqual(wait.station.fit, { key: 'd00000000', n, was: 1 });
});

test('수배전반 대수: 예전에 저장한 안은 용량에서 잡은 대수일 때만 새로 찾는다', () => {
  const { make, design } = field(BLOCKS);
  const old = (count) => {
    const p = make({}, { count });
    delete p.station.fit; // 이 값이 없던 때 저장한 안
    const q = normalizeParams(p);
    assert.equal(q.station.fit, null);
    keepStations(q, design);
    applyHostDesign(q, design);
    fitStations(q);
    return q.station.count;
  };
  assert.ok(old(1) > 1); // 용량에서 잡은 그대로(1대)면 새로 찾고
  assert.equal(old(9), 9); // 손으로 고친 수면 둔다
});

test('수배전반 대수: 찾는 차례와 멈추는 조건', () => {
  const bowl = (low) => (n) => ({ total: (n - low) ** 2, ok: true });
  assert.equal(cheapestCount(bowl(7), 3, { max: 80 }).n, 7);
  assert.equal(cheapestCount(bowl(2), 9, { max: 80 }).n, 2);
  assert.equal(cheapestCount(bowl(50), 3, { max: 12 }).n, 12);
  assert.equal(cheapestCount(bowl(1), 1, { max: 1 }).n, 1);
  // 두 번까지는 나빠져도 더 가 본다
  const bump = (n) => ({ total: { 1: 10, 2: 11, 3: 12, 4: 6 }[n] || 20 + n, ok: true });
  assert.equal(cheapestCount(bump, 1, { max: 80 }).n, 4);
  // 한도를 넘는 대수는 싸도 고르지 않는다. 모두 넘으면 가장 싼 것
  assert.equal(cheapestCount((n) => ({ total: n, ok: n >= 4 }), 2, { max: 80 }).n, 4);
  assert.equal(cheapestCount((n) => ({ total: n, ok: false }), 3, { max: 80 }).n, 1);
  // 시간이 다 됐으면 시작한 대수 그대로
  let calls = 0;
  const slow = (n) => {
    calls += 1;
    return { total: 100 - n, ok: true };
  };
  assert.equal(cheapestCount(slow, 5, { max: 80, until: Date.now() - 1 }).n, 5);
  assert.equal(calls, 1);
});

test('인버터 나누기: 구역이 인버터보다 많으면 가장 가까운 구역끼리 함께 쓰고, 한 대에 몰리지 않는다', () => {
  // 동서로 늘어선 여덟 곳. 700 m 씩 떨어진 큰 곳(스트링 48) 셋 곁에 작은 곳(스트링 4~8)이 60~90 m 떨어져 있다
  const blocks = [
    [0, 0, 12, 2],
    [120, 0, 2, 2],
    [700, 0, 12, 2],
    [820, 0, 1, 2],
    [1400, 0, 12, 2],
    [1520, 0, 2, 1],
    [1600, 0, 2, 2],
    [600, 0, 2, 1],
  ];
  const { make } = field(blocks);
  const strings = blocks.reduce((s, b) => s + 2 * b[2] * b[3], 0);
  const spread = (r) => r.devices.map((d) => Math.max(...d.tables.map((q) => r.tables[q.t].x1)) - Math.min(...d.tables.map((q) => r.tables[q.t].x0)));
  for (const inverters of [4, 6, 7, 8, 9, 12]) {
    const r = evaluate(make({ inverters }));
    assert.equal(r.site.drawing.zones, 8);
    assert.equal(r.devices.length, inverters);
    assert.equal(r.devices.reduce((s, d) => s + d.strings, 0), strings);
    // 먼 구역(700 m 떨어진 큰 곳들)을 한 대가 함께 물지 않는다
    assert.ok(Math.max(...spread(r)) < 350, `${inverters}대: ${spread(r).map(Math.round)}`);
    const most = Math.max(...r.devices.map((d) => d.strings));
    assert.ok(most <= (1.4 * strings) / inverters, `${inverters}대: ${r.devices.map((d) => d.strings)}`);
  }
  // 대수를 정하지 않으면 구역마다 제 기기를 둔다
  const free = evaluate(make({ inverters: 0 }));
  for (const d of free.devices) assert.equal(new Set(d.tables.map((q) => free.tables[q.t].block)).size, 1);
});
