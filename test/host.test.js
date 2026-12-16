// 견적기 안에 내장될 때 쓰는 연결 함수(설계 조건 받기, 단가표 받기, 물량 내보내기) 점검
import test from 'node:test';
import assert from 'node:assert/strict';

import { CABLE_CATEGORIES, CABLE_FAMILIES, priceBookEntry, unitPrice } from '../src/engine/cables.js';
import { DEFAULT_PARAMS, clone, normalizeParams } from '../src/engine/defaults.js';
import { evaluate, summarize } from '../src/engine/evaluate.js';
import { recost } from '../src/engine/optimize.js';
import { HOST_DESIGN_PATHS, HOST_GCR_PATHS, HOST_PLANT_PATHS, HOST_SLACK_PATHS, HOST_TILT_PATHS, applyHostDesign, applyHostPrices, hostCatalog, hostElec, hostExport, hostGcr, hostPlants, hostSlack, hostTilt, pitchForGcr, releaseHostElec } from '../src/engine/host.js';
import { tableDims } from '../src/engine/layout.js';

// 견적기 기본 설계 조건(100 MW, 640 Wp, 스트링 인버터 300 kW, 스테이션 6.6 MVA)
const HOST = { dcMWp: 100, moduleW: 640, moduleL: 2.382, moduleWd: 1.134, modulesPerString: 26, modulesPerTable: 52, inverterType: 'string', inverterKw: 300, dcAcRatio: 1, combinerStrings: 24, stationMva: 6.6 };

test('견적기 설계 조건: 용량·모듈·인버터가 시나리오로 옮겨진다', () => {
  const p = clone(DEFAULT_PARAMS);
  p.station.overrides = { 0: [10, 10] };
  const imp0 = p.module.imp;
  const ratio0 = p.inverter.maxKva / p.inverter.ratedKw;
  assert.equal(applyHostDesign(p, HOST, { seedStations: true }), true);
  assert.equal(p.layout.dcMWp, 100);
  assert.equal(p.module.watt, 640);
  assert.equal(p.module.length, 2.382);
  assert.equal(p.table.modulesPerString, 26);
  assert.equal(p.table.stringsPerTable, 2);
  assert.equal(p.inverter.ratedKw, 300);
  assert.equal(p.inverter.dcAcRatio, 1);
  // 최대 출력은 정격과의 비율을, 전류는 모듈 출력과의 비율을 유지한다
  assert.ok(Math.abs(p.inverter.maxKva / 300 - ratio0) < 0.01);
  assert.ok(Math.abs(p.module.imp / imp0 - 640 / DEFAULT_PARAMS.module.watt) < 0.002);
  // 수배전반 수는 견적기 식(교류 용량 ÷ 스테이션 용량, 올림)과 같게 시작한다
  assert.equal(p.station.count, Math.ceil(100000 / 6600));
  // 배치가 달라지므로 손으로 옮긴 수배전반 위치는 지운다
  assert.deepEqual(p.station.overrides, {});

  // 같은 값을 다시 주면 바뀐 것이 없고, 수배전반 수도 건드리지 않는다
  p.station.count = 20;
  p.station.overrides = { 1: [5, 5] };
  assert.equal(applyHostDesign(p, HOST), false);
  assert.equal(p.station.count, 20);
  assert.deepEqual(p.station.overrides, { 1: [5, 5] });

  // 값이 이상하면 그 항목은 건너뛴다
  const q = clone(p);
  applyHostDesign(q, { dcMWp: -1, moduleW: 'x', inverterType: 'micro', modulesPerTable: 50 });
  assert.deepEqual(q, p);

  // 센트럴로 바뀌면 인버터를 수배전반 옆에 모으는 배치는 쓸 수 없다
  const c = clone(DEFAULT_PARAMS);
  c.inverter.placement = 'station';
  applyHostDesign(c, { ...HOST, inverterType: 'central', inverterKw: 4400 });
  assert.equal(c.inverter.type, 'central');
  assert.equal(c.inverter.placement, 'roadside');

  // 계산이 끝까지 돌고, 용량이 견적기 값과 맞는다
  const s = summarize(evaluate(p));
  assert.ok(Math.abs(s.dcMWp - 100) < 0.5, `DC ${s.dcMWp}`);
  assert.ok(Math.abs(s.acMW - 100) < 1.5, `AC ${s.acMW}`);
  for (const path of HOST_DESIGN_PATHS) assert.ok(path.split('.').reduce((o, k) => o[k], normalizeParams(p)) !== undefined, path);
});

test('견적기 단가표: 그 단가로 계산하고, 금속 단가를 바꾸면 금속분만 움직인다', () => {
  const fam = CABLE_FAMILIES['lv-al'];
  const book = { cu0: 18000, al0: 4000, label: '2026-10 시세', items: { 'lv-al|240': { p: 9000, cu: 0, al: 2600 }, 'mv-al|240': { p: 30000, cu: 9000, al: 2600 } } };
  const econ = DEFAULT_PARAMS.econ;
  assert.equal(unitPrice(fam, 240, { ...econ, cuPrice: 18000, alPrice: 4000 }, {}, book), 9000);
  // 알루미늄 값이 두 배면 금속분(2,600원)만 두 배가 된다
  assert.equal(unitPrice(fam, 240, { ...econ, cuPrice: 18000, alPrice: 8000 }, {}, book), 9000 + 2600);
  // 동심중성선이 든 내부망 알루미늄 케이블은 동 값에도 움직인다
  assert.equal(unitPrice(CABLE_FAMILIES['mv-al'], 240, { ...econ, cuPrice: 36000, alPrice: 4000 }, {}, book), 30000 + 9000);
  // 사용자가 직접 넣은 단가가 먼저다
  assert.equal(unitPrice(fam, 240, econ, { 'lv-al|240': 7777 }, book), 7777);
  // 단가표에 없는 굵기는 추정식 그대로
  assert.equal(unitPrice(fam, 300, econ, {}, book), unitPrice(fam, 300, econ, {}));
  assert.equal(priceBookEntry(book, 'lv-al|300'), null);
  // 금속분이 단가보다 크게 적혀 있어도 음수 고정분이 생기지 않는다
  const odd = priceBookEntry({ cu0: 100, al0: 100, items: { k: { p: 100, cu: 150, al: 50 } } }, 'k');
  assert.ok(Math.abs(odd.fixed) < 1e-9 && Math.abs(odd.kCu * 100 + odd.kAl * 100 - 100) < 1e-9);

  // 시나리오에 싣기: 금속 단가 가정이 단가표 기준값으로 맞춰진다
  const p = clone(DEFAULT_PARAMS);
  assert.equal(applyHostPrices(p, book), true);
  assert.equal(p.econ.cuPrice, 18000);
  assert.equal(p.econ.alPrice, 4000);
  assert.equal(applyHostPrices(p, book), false);
  // 정규화해도 단가표가 남는다(잘못된 모양이면 버린다)
  assert.deepEqual(normalizeParams(p).cables.priceBook.items, book.items);
  assert.equal(normalizeParams({ ...p, cables: { ...p.cables, priceBook: { items: 3 } } }).cables.priceBook, null);
  // 단가표를 떼면 추정식으로 돌아간다
  const q = clone(p);
  assert.equal(applyHostPrices(q, null), true);
  assert.equal(q.cables.priceBook, null);
});

test('견적기 단가표: 모든 굵기에 단가를 주면 케이블비가 그 단가 × 길이와 같고, 단가 재계산과도 맞는다', () => {
  // 모든 계열·굵기에 추정식의 1.3배 단가를 준 단가표(금속분은 추정식의 금속분 그대로)
  const base = normalizeParams(DEFAULT_PARAMS);
  const items = {};
  for (const f of hostCatalog()) {
    const fam = CABLE_FAMILIES[f.id];
    for (const s of f.sizes) {
      const kgCu = fam.material === 'Cu' ? (s * 8.9) / 1000 : 0;
      const kgAl = fam.material === 'Al' ? (s * 2.7) / 1000 : 0;
      items[`${f.id}|${s}`] = { p: Math.round(unitPrice(fam, s, base.econ, {}) * 1.3), cu: kgCu * base.econ.cuPrice, al: kgAl * base.econ.alPrice };
    }
  }
  const p = clone(DEFAULT_PARAMS);
  applyHostPrices(p, { cu0: base.econ.cuPrice, al0: base.econ.alPrice, label: '시험', items });
  const r = evaluate(p);
  for (const b of r.boq) {
    assert.equal(b.unitPrice, items[`${b.family}|${b.size}`].p, `${b.family} ${b.size}`);
    assert.ok(Math.abs(b.cost - b.cableLen * b.unitPrice) < 1);
  }
  const r0 = evaluate(DEFAULT_PARAMS);
  assert.ok(r.cost.cable > r0.cost.cable * 1.1, '단가가 비싸졌으니 케이블비가 늘어야 한다');

  // 금속 단가만 바꿔 다시 계산한 값이, 저장해 둔 계수로 재계산한 값과 맞는다(굵기 선정이 바뀌지 않는 '최소 굵기' 방식)
  const econ2 = { ...r.params.econ, cuPrice: r.params.econ.cuPrice * 1.5, alPrice: r.params.econ.alPrice * 0.8 };
  const p2 = clone(p);
  p2.econ.cuPrice = econ2.cuPrice;
  p2.econ.alPrice = econ2.alPrice;
  const r2 = evaluate(p2);
  const again = recost(r.cost.model, econ2);
  assert.ok(Math.abs(again.cable - r2.cost.cable) / r2.cost.cable < 0.002, `${again.cable} vs ${r2.cost.cable}`);
});

test('물량 내보내기: 견적 항목으로 옮길 길이·개수가 계산 결과와 맞는다', () => {
  const p = clone(DEFAULT_PARAMS);
  applyHostDesign(p, HOST, { seedStations: true });
  const r = evaluate(p);
  const s = summarize(r);
  const x = hostExport(r);
  assert.equal(x.v, 1);
  assert.equal(x.counts.stations, s.nStations);
  assert.equal(x.counts.feeders, s.nFeeders);
  assert.equal(x.counts.inverters, s.nDevices);
  assert.equal(x.counts.combiners, 0);
  assert.equal(x.counts.strings, r.totals.nStrings);
  assert.ok(Math.abs(x.trench.totalM - s.kmTrench * 1000) < 1e-6);
  assert.ok(Math.abs(x.station.kvaSum - r.stations.reduce((a, S) => a + S.kva, 0)) < 1e-6);
  assert.equal(x.mv.kv, 22.9);
  assert.equal(x.mv.name, '22.9kV');
  assert.ok(!('cls' in x.mv) && !('equipPct' in x.mv) && !('termPct' in x.mv)); // 내부망은 22.9kV 하나라 전압 등급·할증을 내보내지 않는다
  // 케이블: 단심 길이 합이 전체 연장과 같고, 조 길이 × 도체 수 = 단심 길이
  const sum = x.cables.reduce((a, c) => a + c.conductorM, 0);
  assert.ok(Math.abs(sum - r.totals.cableLen) < 1e-6);
  for (const c of x.cables) {
    assert.equal(c.conductors, CABLE_CATEGORIES[c.cat].conductors);
    assert.ok(Math.abs(c.setM * c.conductors - c.conductorM) < 1e-6);
    assert.equal(c.ends, c.circuits * c.conductors * c.parallel * 2);
    assert.equal(c.cls, { dcString: 'dclv', dcMain: 'dclv', lv: 'aclv', mv: 'acmv' }[c.cat]);
    assert.ok(c.setM >= c.routeM * c.parallel - 1e-6, '조 길이는 경로 길이(병렬 포함)보다 짧을 수 없다');
    assert.equal(c.installPerM, { dcString: 400, dcMain: 3000, lv: 3000, mv: 6000 }[c.cat]);
  }
  const by = (cls) => x.cables.filter((c) => c.cls === cls).reduce((a, c) => a + c.conductorM, 0) / 1000;
  assert.ok(Math.abs(by('dclv') - (s.kmDcString + s.kmDcMain)) < 1e-6);
  assert.ok(Math.abs(by('aclv') - s.kmLv) < 1e-6);
  assert.ok(Math.abs(by('acmv') - s.kmMv) < 1e-6);
  assert.equal(x.priced.by, 'model');
  // JSON 으로 그대로 보낼 수 있어야 한다
  assert.deepEqual(JSON.parse(JSON.stringify(x)), x);

  // 센트럴: 현장 기기는 접속반, 집전은 DC 간선
  const c = clone(p);
  applyHostDesign(c, { ...HOST, inverterType: 'central', inverterKw: 4400 });
  const xc = hostExport(evaluate(c));
  assert.equal(xc.counts.inverters, null);
  assert.ok(xc.counts.combiners > 0);
  assert.ok(xc.cables.some((k) => k.cat === 'dcMain'));
  assert.ok(!xc.cables.some((k) => k.cat === 'lv'));

  // 예전에 33kV 로 저장해 둔 안도 22.9kV 로 계산해 내보낸다
  const h = clone(p);
  h.mv.voltageKv = 33;
  h.cables.mv.family = 'mv33-cu';
  const xh = hostExport(evaluate(h));
  assert.equal(xh.mv.kv, 22.9);
  assert.ok(xh.cables.filter((k) => k.cat === 'mv').length > 0 && xh.cables.filter((k) => k.cat === 'mv').every((k) => k.family === 'mv-cu'));
});

test('지면피복률: 견적기의 GCR 에서 행 간격이 정해지고, 어레이가 차지하는 땅이 견적기 식과 맞는다', () => {
  const p = clone(DEFAULT_PARAMS);
  applyHostDesign(p, HOST, { seedStations: true });
  const pitch0 = p.layout.rowPitch;
  // GCR 을 주지 않으면 행 간격은 그대로다
  assert.equal(pitch0, DEFAULT_PARAMS.layout.rowPitch);
  assert.equal(hostGcr(HOST), null);
  for (const bad of [0, -1, 1, 1.2, 'x', null]) assert.equal(hostGcr({ gcr: bad }), null, String(bad));

  p.station.overrides = { 0: [1, 1] };
  assert.equal(applyHostDesign(p, { ...HOST, gcr: 0.4 }), true);
  // 2단 세로배열: 경사 방향 길이 = 2 × 2.382 + 0.02
  assert.ok(Math.abs(p.layout.rowPitch - (2 * 2.382 + 0.02) / 0.4) < 0.006, `행 간격 ${p.layout.rowPitch}`);
  assert.equal(p.layout.rowPitch, pitchForGcr(p, 0.4));
  assert.ok(Math.abs(tableDims(p).gcr - 0.4) < 0.001);
  assert.deepEqual(p.station.overrides, {}, '배치가 달라지므로 손으로 옮긴 위치는 지운다');
  assert.equal(applyHostDesign(p, { ...HOST, gcr: 0.4 }), false, '같은 값이면 바뀐 것이 없다');
  assert.deepEqual(HOST_GCR_PATHS, ['layout.rowPitch']);
  // 아주 촘촘하거나 성긴 값도 계산이 깨지지 않는 범위로 자른다
  assert.equal(pitchForGcr(p, 0.05), 40);
  assert.ok(pitchForGcr(p, 0.95) >= 2);

  const r = evaluate(p);
  const x = hostExport(r);
  // 견적기: 어레이 땅 = 모듈 면적 ÷ GCR. 모듈 사이 틈(2 cm)만큼만 다르다
  const modules = r.totals.nTables * 52;
  const hostArray = (modules * 2.382 * 1.134) / 0.4;
  assert.ok(Math.abs(x.site.arrayM2 / hostArray - 1) < 0.03, `어레이 ${x.site.arrayM2} vs ${hostArray}`);
  // 부지는 도로·이격만큼 더 크고, 견적기의 부대면적 30% 안쪽이다
  assert.ok(x.site.areaM2 > x.site.arrayM2 * 1.02 && x.site.areaM2 < hostArray * 1.3, `부지 ${x.site.areaM2}`);
  assert.ok(Math.abs(x.site.gcr - 0.4) < 0.001);
  assert.equal(x.site.rowPitch, p.layout.rowPitch);
  assert.ok(Math.abs(x.site.areaM2 / 1e4 - x.capacity.areaHa) < 1e-9);

  // 행 간격이 넓어지면 남북으로 가는 케이블이 길어진다
  const q = clone(p);
  q.layout.rowPitch = pitch0;
  const x0 = hostExport(evaluate(q));
  const km = (xx, cls) => xx.cables.filter((c) => c.cls === cls).reduce((a, c) => a + c.conductorM, 0) / 1000;
  assert.ok(km(x, 'aclv') > km(x0, 'aclv'), '저압');
  assert.ok(km(x, 'acmv') > km(x0, 'acmv'), '내부망');
  assert.ok(x.site.areaM2 > x0.site.areaM2);
});

test('모듈 경사각: 견적기 값을 받아 구조물 투영 폭이 달라지고, 행 간격은 지면피복률이 정한다', () => {
  const p = clone(DEFAULT_PARAMS);
  applyHostDesign(p, { ...HOST, gcr: 0.4 }, { seedStations: true });
  assert.equal(p.layout.tilt, DEFAULT_PARAMS.layout.tilt, '경사각을 주지 않으면 그대로');
  assert.equal(hostTilt(HOST), null);
  for (const bad of [-1, 61, 'x', null, '']) assert.equal(hostTilt({ tilt: bad }), null, String(bad));
  assert.equal(hostTilt({ tilt: 0 }), 0);
  assert.deepEqual(HOST_TILT_PATHS, ['layout.tilt']);

  const pitch = p.layout.rowPitch;
  const depth20 = tableDims(p).tableDepth;
  p.station.overrides = { 0: [1, 1] };
  assert.equal(applyHostDesign(p, { ...HOST, gcr: 0.4, tilt: 30 }), true);
  assert.equal(p.layout.tilt, 30);
  assert.equal(p.layout.rowPitch, pitch, '행 간격은 지면피복률에서만 정해진다');
  assert.ok(Math.abs(tableDims(p).tableDepth / depth20 - Math.cos((30 * Math.PI) / 180) / Math.cos((20 * Math.PI) / 180)) < 1e-9);
  assert.deepEqual(p.station.overrides, {}, '배치가 달라지므로 손으로 옮긴 위치는 지운다');
  assert.equal(applyHostDesign(p, { ...HOST, gcr: 0.4, tilt: 30 }), false);
  // 이상한 값이면 건드리지 않는다
  applyHostDesign(p, { ...HOST, gcr: 0.4, tilt: 95 });
  assert.equal(p.layout.tilt, 30);
  // 계산이 끝까지 돌고, 어레이가 차지하는 땅은 경사각과 무관하다(행 간격이 같으므로)
  const x30 = hostExport(evaluate(p));
  const q = clone(p);
  q.layout.tilt = 10;
  const x10 = hostExport(evaluate(q));
  assert.ok(Math.abs(x30.site.arrayM2 - x10.site.arrayM2) < 1e-6);
  assert.ok(x30.cables.length >= 3 && x30.warnings.errors === 0);
});

test('단위 발전소로 나눈 단지: 수배전반 수 = 발전소 수이고, 수배전반마다 인버터 대수가 같다', () => {
  // 60 MW 를 1 MW 발전소 60개로: 발전소마다 스트링 60개(998 kW) · 450 kW 인버터 2대
  const N = 60;
  const KW = 450;
  const perPlant = Math.floor(1e6 / (640 * 26));
  const dcMWp = (N * perPlant * 640 * 26) / 1e6;
  const H = { ...HOST, dcMWp, inverterKw: KW, gcr: 0.4, stationMva: 1, inverters: N * 2, plants: N };
  const p = clone(DEFAULT_PARAMS);
  p.station.overrides = { 0: [1, 1] };
  assert.equal(applyHostDesign(p, H, { seedStations: true }), true);
  assert.equal(p.station.count, N);
  assert.equal(p.station.plants, N);
  assert.deepEqual(p.station.overrides, {});
  assert.equal(hostPlants(H), N);
  assert.equal(hostPlants({ plants: 0 }), 0);
  assert.equal(hostPlants({}), 0);
  assert.deepEqual(HOST_PLANT_PATHS, ['station.count', 'station.balanceTol']);

  const r = evaluate(p);
  const x = hostExport(r);
  assert.equal(r.totals.nStations, N);
  assert.equal(r.totals.nDevices, N * 2);
  assert.equal(r.totals.nStrings, N * perPlant);
  assert.ok(r.stations.every((S) => S.devs.length === 2), '발전소마다 인버터 2대');
  assert.equal(x.station.devMin, 2);
  assert.equal(x.station.devMax, 2);
  assert.equal(x.station.kwMax, 2 * KW);
  assert.equal(x.station.plants, N);
  assert.equal(x.counts.stations, N);
  // 발전소마다 스트링 수는 60개 안팎(인버터에 고르게 나눈 뒤 가까운 두 대를 묶으므로 하나쯤 다를 수 있다)
  assert.ok(r.stations.every((S) => Math.abs(S.strings - perPlant) <= 1), JSON.stringify(r.stations.map((S) => S.strings)));
  assert.equal(r.warnings.filter((w) => w.level === 'error').length, 0);
  // 수배전반은 자기 인버터 곁에 놓인다: 같은 자리를 고른 수배전반이 멀리 밀려나지 않게 도로를 따라 후보 지점을 촘촘히 둔다
  const far = r.stations.map((S) => Math.max(...S.devs.map((id) => Math.hypot(r.devices[id].x - S.x, r.devices[id].y - S.y))));
  far.sort((a, b) => a - b);
  assert.ok(far[far.length - 1] < 400 && far[Math.floor(far.length / 2)] < 100, `가장 먼 인버터까지 ${far[far.length - 1].toFixed(0)} m, 중앙값 ${far[Math.floor(far.length / 2)].toFixed(0)} m`);
  assert.ok(x.cables.filter((c) => c.cat === 'lv').reduce((a, c) => a + c.setM, 0) / (N * 2) < 80, '인버터 한 대의 저압 케이블은 수십 m');
  // 같은 값을 다시 주면 바뀐 것이 없다
  assert.equal(applyHostDesign(p, H), false);

  // 편차 허용을 크게 두어도 발전소로 나눈 단지는 똑같이 나눈다(인버터 16대씩인 경우)
  const q = clone(DEFAULT_PARAMS);
  q.station.balanceTol = 30;
  applyHostDesign(q, { ...HOST, dcMWp: 30, inverterKw: 125, inverters: 15 * 16, plants: 15, gcr: 0.4 }, { seedStations: true });
  const rq = evaluate(q);
  assert.ok(rq.stations.length === 15 && rq.stations.every((S) => S.devs.length === 16), JSON.stringify(rq.stations.map((S) => S.devs.length)));

  // 무효전력 여유로 인버터를 발전소마다 3대씩 넣은 경우: 대수는 그대로 받고, 수배전반·내부망이 받는 전력은 모듈 용량 기준으로 묶인다
  const m3 = clone(p);
  applyHostDesign(m3, { ...H, inverters: N * 3 });
  const r3 = evaluate(m3);
  const x3 = hostExport(r3);
  assert.equal(x3.counts.inverters, N * 3);
  assert.ok(r3.stations.every((S) => S.devs.length === 3));
  assert.equal(x3.station.kwMax, 3 * KW);
  assert.ok(x3.station.kwpMax > 950 && x3.station.kwpMax < 1050, `발전소 하나의 모듈 용량 ${x3.station.kwpMax}`);
  const ratio = m3.inverter.maxKva / m3.inverter.ratedKw;
  assert.ok(r3.stations.every((S) => S.kva <= S.kwp * ratio + 1e-6 && S.kva < 3 * m3.inverter.maxKva), '수배전반 피상전력은 모듈 용량 × (최대 피상전력 ÷ 정격)까지');
  assert.ok(x3.station.kvaSum < x.station.kvaSum * 1.12, '인버터를 1.5배 넣어도 내부망 부하는 거의 그대로');
  // 피더 수는 부하(거의 그대로)에 맞게 나온다: 인버터 정격 합(1.5배)대로였다면 6회선 넘게 필요하다
  assert.ok(x3.counts.feeders <= Math.ceil(x3.station.kvaSum / 1000 / m3.mv.feederMaxMva) + 2, `피더 ${x3.counts.feeders}`);
  assert.ok(r3.feeders.every((f) => f.kva / 1000 <= m3.mv.feederMaxMva + 1e-6));
  // 인버터가 모듈 용량에 맞으면(2대씩) 묶지 않는다
  assert.ok(r.stations.every((S) => Math.abs(S.kva - 2 * p.inverter.maxKva) < 1e-6));

  // 한 발전소로 되돌리면 수배전반 수를 스테이션 용량에서 다시 잡고, 다시 고를 수 있다
  const all = Math.floor((dcMWp * 1000) / KW);
  assert.equal(applyHostDesign(p, { ...H, stationMva: 6.6, inverters: all, plants: 0 }), true);
  assert.equal(p.station.plants, 0);
  assert.equal(p.station.count, Math.ceil((dcMWp * 1000) / 6600));
  const back = evaluate(p);
  assert.ok(back.stations.some((S) => S.devs.length !== back.stations[0].devs.length), '한 발전소면 수배전반마다 대수가 달라도 된다');
  // plants 를 주지 않으면(예전 바깥 프로그램) 수배전반 수를 건드리지 않는다
  p.station.count = 7;
  applyHostDesign(p, { ...HOST, dcMWp, inverterKw: KW, gcr: 0.4, inverters: all });
  assert.equal(p.station.count, 7);
  assert.equal(normalizeParams({}).station.plants, 0);
});

test('도로와 둘레: 남북·동서 도로 길이와 부지 둘레를 내보낸다', () => {
  const p = clone(DEFAULT_PARAMS);
  applyHostDesign(p, { ...HOST, gcr: 0.4 }, { seedStations: true });
  const r = evaluate(p);
  const x = hostExport(r);
  const bb = r.site.bbox;
  const W = bb.maxX - bb.minX;
  const Hh = bb.maxY - bb.minY;
  // 자동 직사각형 부지: 둘레 = 2(W+H), 남북 도로는 부지 높이만큼, 동서 도로는 부지 폭만큼
  assert.ok(Math.abs(x.site.perimM - 2 * (W + Hh)) < 1e-6);
  assert.ok(Math.abs(x.site.roadGridM - (r.site.roadsV.length * Hh + r.site.roadsH.length * W)) < 1e-6, `${x.site.roadGridM}`);
  assert.ok(x.site.roadGridM > 1000 && x.site.perimM > 1000);
  assert.equal(x.site.roadWidth, p.layout.roadWidth);
  // 도로를 촘촘히 내면(밴드를 좁히면) 도로가 길어진다
  const q = clone(p);
  q.layout.tablesPerBand = 5;
  const xq = hostExport(evaluate(q));
  assert.ok(xq.site.roadGridM > x.site.roadGridM * 1.3);
  // 사용자 부지(ㄱ자형): 둘레는 다각형 둘레, 도로는 부지 안쪽 구간만
  const u = clone(p);
  u.site.mode = 'polygon';
  u.site.polygon = [[0, 0], [1380, 0], [1380, 480], [700, 480], [700, 940], [0, 940]];
  const xu = hostExport(evaluate(u));
  assert.ok(Math.abs(xu.site.perimM - (1380 + 480 + 680 + 460 + 700 + 940)) < 1e-6);
  assert.ok(xu.site.roadGridM > 0 && xu.site.roadGridM < (evaluate(u).site.roadsV.length * 940 + evaluate(u).site.roadsH.length * 1380));
});

test('케이블 여장률: 견적기 값을 받아 모든 케이블 길이에 적용한다', () => {
  const p = clone(DEFAULT_PARAMS);
  applyHostDesign(p, { ...HOST, gcr: 0.4 }, { seedStations: true });
  assert.equal(p.cables.slack, DEFAULT_PARAMS.cables.slack, '주지 않으면 그대로');
  assert.equal(hostSlack(HOST), null);
  for (const bad of [0.9, 1.6, 'x', null, '']) assert.equal(hostSlack({ slack: bad }), null, String(bad));
  assert.equal(hostSlack({ slack: 1 }), 1);
  assert.deepEqual(HOST_SLACK_PATHS, ['cables.slack']);

  const x5 = hostExport(evaluate(p));
  p.station.overrides = { 1: [300, 300] };
  assert.equal(applyHostDesign(p, { ...HOST, gcr: 0.4, slack: 1.15 }), true, '바뀌었으면 다시 계산하라고 알린다');
  assert.equal(p.cables.slack, 1.15);
  assert.deepEqual(p.station.overrides, { 1: [300, 300] }, '배치는 그대로이므로 손으로 옮긴 위치는 남긴다');
  assert.equal(applyHostDesign(p, { ...HOST, gcr: 0.4, slack: 1.15 }), false);
  p.station.overrides = {};
  const x15 = hostExport(evaluate(p));
  // 경로 길이에만 곱하므로(단말 여유는 그대로) 길이는 1.15/1.05 배보다 조금 덜 늘고, 구분마다 모두 늘어난다
  const km = (x, cat) => x.cables.filter((c) => c.cat === cat).reduce((a, c) => a + c.conductorM, 0);
  for (const cat of ['dcString', 'lv', 'mv']) {
    const k = km(x15, cat) / km(x5, cat);
    assert.ok(k > 1.03 && k <= 1.15 / 1.05 + 0.02, `${cat} ${k.toFixed(4)}`);
  }
  // 이상한 값이면 건드리지 않는다
  applyHostDesign(p, { ...HOST, gcr: 0.4, slack: 3 });
  assert.equal(p.cables.slack, 1.15);
});

test('인버터 대수: 견적기가 정한 대수 그대로 묶고, 교류 용량도 그 대수 × 정격이 된다', () => {
  // 320 kW 인버터: 스트링 수를 반올림하면(19개) 용량 기준 대수(312대)보다 여러 대 많아진다
  const H = { ...HOST, inverterKw: 320 };
  const p = clone(DEFAULT_PARAMS);
  applyHostDesign(p, H, { seedStations: true });
  const auto = evaluate(p);
  assert.ok(auto.totals.nDevices > 312, `자동 ${auto.totals.nDevices}`);

  assert.equal(applyHostDesign(p, { ...H, inverters: 312 }), true);
  assert.equal(p.inverter.count, 312);
  const r = evaluate(p);
  assert.equal(r.totals.nDevices, 312);
  assert.ok(Math.abs(r.totals.acKw - 312 * 320) < 1e-6);
  assert.equal(hostExport(r).counts.inverters, 312);
  // 스트링은 하나도 빠지지 않고, 인버터마다 고르게(차이 1 이하) 물린다
  const per = r.devices.map((d) => d.strings);
  assert.equal(per.reduce((a, b) => a + b, 0), r.totals.nStrings);
  assert.ok(Math.max(...per) - Math.min(...per) <= 1);
  assert.equal(r.stations.reduce((a, S) => a + S.devs.length, 0), 312);
  // 같은 대수를 다시 주면 바뀐 것이 없고, 대수를 주지 않으면 그대로 둔다
  assert.equal(applyHostDesign(p, { ...H, inverters: 312 }), false);
  applyHostDesign(p, H);
  assert.equal(p.inverter.count, 312);
  // 이상한 값이면 자동으로 돌아간다
  applyHostDesign(p, { ...H, inverters: 0 });
  assert.equal(p.inverter.count, 0);
  // 센트럴이면 쓰지 않는다(접속반 수는 스트링 수에서 정해진다)
  const c = clone(DEFAULT_PARAMS);
  applyHostDesign(c, { ...HOST, inverterType: 'central', inverterKw: 4400, inverters: 22 });
  assert.equal(c.inverter.count, 0);
  const rc = evaluate(c);
  assert.equal(rc.totals.nDevices, Math.ceil(rc.totals.nStrings / 24));
  // 대수가 스트링 수보다 많아도 깨지지 않는다
  const t = clone(DEFAULT_PARAMS);
  applyHostDesign(t, { ...HOST, dcMWp: 1, inverters: 5000 });
  const rt = evaluate(t);
  assert.ok(rt.totals.nDevices <= rt.totals.nStrings && rt.totals.nDevices > 0);
  // 저장했다 불러와도 남는다
  assert.equal(normalizeParams(JSON.parse(JSON.stringify(p))).inverter.count, 0);
  p.inverter.count = 312;
  assert.equal(normalizeParams(JSON.parse(JSON.stringify(p))).inverter.count, 312);
  assert.equal(normalizeParams({}).inverter.count, 0);
});

test('케이블 목록: 견적기가 단가를 매길 계열과 굵기를 모두 알려 준다', () => {
  const cat = hostCatalog();
  assert.deepEqual(cat.map((f) => f.id).sort(), Object.keys(CABLE_FAMILIES).sort());
  for (const f of cat) {
    assert.ok(f.sizes.length >= 2 && f.sizes.every((s) => s > 0), f.id);
    assert.ok(f.material === 'Cu' || f.material === 'Al');
  }
  assert.ok(!cat.some((f) => /^mv33-/.test(f.id)) && cat.every((f) => !('kvClass' in f)));
});

test('견적기가 고른 모듈·인버터의 전기 사양: 준 값은 그대로 쓰고, 안 준 값은 전처럼 어림한다', () => {
  const SPEC = { moduleVmp: 41.2, moduleImp: 15.54, moduleIsc: 16.45, inverterMaxKva: 330, inverterAcV: 690 };
  // 주지 않으면 따르는 변수가 없고(잠그지 않는다), 전류는 모듈 출력에 비례해 어림한다
  assert.deepEqual(hostElec(HOST), {});
  const base = clone(DEFAULT_PARAMS);
  applyHostDesign(base, HOST, { seedStations: true });
  assert.ok(Math.abs(base.module.isc / DEFAULT_PARAMS.module.isc - 640 / DEFAULT_PARAMS.module.watt) < 0.002);
  assert.equal(base.module.vmp, DEFAULT_PARAMS.module.vmp);
  assert.equal(base.inverter.acVoltage, DEFAULT_PARAMS.inverter.acVoltage);

  // 주면 그 값이 들어가고, 그 변수들이 잠글 목록이 된다
  const p = clone(DEFAULT_PARAMS);
  assert.equal(applyHostDesign(p, { ...HOST, ...SPEC }, { seedStations: true }), true);
  assert.deepEqual([p.module.vmp, p.module.imp, p.module.isc, p.inverter.maxKva, p.inverter.acVoltage], [41.2, 15.54, 16.45, 330, 690]);
  assert.deepEqual(Object.keys(hostElec({ ...HOST, ...SPEC })).sort(), ['inverter.acVoltage', 'inverter.maxKva', 'module.imp', 'module.isc', 'module.vmp']);
  assert.equal(applyHostDesign(p, { ...HOST, ...SPEC }), false);
  // 정리(normalizeParams)를 거쳐도 그대로다
  const n = normalizeParams(p);
  assert.deepEqual([n.module.vmp, n.module.imp, n.module.isc, n.inverter.maxKva, n.inverter.acVoltage], [41.2, 15.54, 16.45, 330, 690]);

  // 계산에 실제로 쓰인다: 단락 전류가 크면 스트링 케이블의 설계 전류가, 교류 전압이 낮으면 저압 케이블의 전류가 커진다
  const r0 = evaluate(base);
  const r1 = evaluate(p);
  assert.equal(r1.totals.nStrings, r0.totals.nStrings);
  assert.equal(r1.totals.nDevices, r0.totals.nDevices);
  const lossDc = (r) => r.boq.filter((b) => b.cat === 'dcString').reduce((s, b) => s + b.cableLen, 0);
  assert.ok(lossDc(r1) > 0 && Math.abs(lossDc(r1) - lossDc(r0)) < 1e-6, '경로는 그대로다');
  assert.notEqual(JSON.stringify(r1.boq.map((b) => [b.cat, b.size, b.parallel])) + r1.totals.lossW.toFixed(3), JSON.stringify(r0.boq.map((b) => [b.cat, b.size, b.parallel])) + r0.totals.lossW.toFixed(3));

  // 일부만 주면 준 것만 따른다. 모듈 출력이 바뀌면 안 준 값은 출력에 비례해 어림한다
  const q = clone(DEFAULT_PARAMS);
  applyHostDesign(q, { ...HOST, moduleIsc: 16.45 });
  assert.equal(q.module.isc, 16.45);
  assert.ok(Math.abs(q.module.imp / DEFAULT_PARAMS.module.imp - 640 / DEFAULT_PARAMS.module.watt) < 0.002);
  assert.deepEqual(hostElec({ ...HOST, moduleIsc: 16.45 }), { 'module.isc': 16.45 });

  // 받는 범위 밖이거나 숫자가 아니면 받지 않는다. 최대 피상전력이 정격보다 작아도 받지 않는다
  const bad = { ...HOST, moduleVmp: 0, moduleImp: 'x', moduleIsc: 80, inverterMaxKva: 250, inverterAcV: 22900 };
  assert.deepEqual(hostElec(bad), {});
  const b = clone(base);
  assert.equal(applyHostDesign(b, bad), false);
  assert.deepEqual(b, base);
  assert.deepEqual(hostElec({ ...HOST, inverterMaxKva: 300 }), { 'inverter.maxKva': 300 });
  assert.deepEqual(hostElec(null), {});

  // 센트럴 인버터면 인버터 값은 받지 않는다(모듈 값은 받는다)
  const cen = { ...HOST, ...SPEC, inverterType: 'central', inverterKw: 4400 };
  assert.deepEqual(Object.keys(hostElec(cen)).sort(), ['module.imp', 'module.isc', 'module.vmp']);
  const c = clone(DEFAULT_PARAMS);
  applyHostDesign(c, cen, { seedStations: true });
  assert.equal(c.module.isc, 16.45);
  assert.equal(c.inverter.acVoltage, DEFAULT_PARAMS.inverter.acVoltage);

  // applyHostDesign 만으로는 주던 값을 안 줘도 마지막 값이 남는다(되돌리는 것은 releaseHostElec). 모듈 출력이 바뀌면 거기서 비례해 어림한다
  const u = clone(p);
  assert.equal(applyHostDesign(u, HOST), false);
  assert.equal(u.module.isc, 16.45);
  applyHostDesign(u, { ...HOST, moduleW: 720 });
  assert.ok(Math.abs(u.module.isc - 16.45 * 720 / 640) < 0.006);
  assert.equal(u.module.vmp, 41.2);
});

test('모듈 출력 = Vmp × Imp: 하나만 주면 나머지를 출력에서 정한다', () => {
  assert.deepEqual(hostElec({ moduleW: 640, moduleVmp: 43.5 }), { 'module.vmp': 43.5, 'module.imp': 14.71, 'module.isc': 15.63 });
  assert.deepEqual(hostElec({ moduleW: 640, moduleImp: 16 }), { 'module.imp': 16, 'module.vmp': 40, 'module.isc': 17.01 });
  // 준 값은 건드리지 않는다
  assert.deepEqual(hostElec({ moduleW: 640, moduleVmp: 43.5, moduleImp: 14.8, moduleIsc: 15.5 }), { 'module.vmp': 43.5, 'module.imp': 14.8, 'module.isc': 15.5 });
  assert.deepEqual(hostElec({ moduleW: 640, moduleIsc: 15.5 }), { 'module.isc': 15.5 });
  // 정한 값이 받는 범위를 벗어나면(잘못 적은 Vmp) 넣지 않는다
  assert.deepEqual(hostElec({ moduleW: 640, moduleVmp: 6 }), { 'module.vmp': 6 });
});

test('주던 모듈·인버터 사양을 빼면 어림값으로 돌아간다', () => {
  const send = (p, was, now) => {
    const freed = releaseHostElec(p, was, now);
    return applyHostDesign(p, now) || freed;
  };
  const fresh = (hd) => {
    const p = clone(DEFAULT_PARAMS);
    applyHostDesign(p, hd, { seedStations: true });
    return p;
  };
  const SPEC = { moduleVmp: 40, inverterAcV: 690, inverterMaxKva: 310 };
  const p = fresh(HOST);
  const before = clone(p);
  assert.equal(send(p, HOST, { ...HOST, ...SPEC }), true);
  assert.deepEqual([p.module.vmp, p.module.imp, p.inverter.acVoltage, p.inverter.maxKva], [40, 16, 690, 310]);
  assert.equal(send(p, { ...HOST, ...SPEC }, HOST), true);
  assert.deepEqual([p.module, p.inverter], [before.module, before.inverter]);
  assert.equal(releaseHostElec(p, HOST, HOST), false);

  // 받던 적이 없는 값은 배선안에 넣어 둔 그대로 둔다
  p.module.vmp = 42;
  p.inverter.acVoltage = 690;
  assert.equal(send(p, HOST, HOST), false);
  assert.deepEqual([p.module.vmp, p.inverter.acVoltage], [42, 690]);

  // 무엇을 적었다가 무엇으로 바꾸든, 처음부터 그 조건으로 시작한 것과 같다(출력·정격을 함께 바꿔도)
  const designs = [];
  for (const moduleW of [640, 650, 720]) for (const spec of [{}, { moduleVmp: 41.2 }, { moduleIsc: 16.45 }, { moduleVmp: 44.6, moduleImp: 14.5, moduleIsc: 15.3 }]) for (const inv of [{}, { inverterKw: 125, inverterMaxKva: 137.5, inverterAcV: 380 }]) designs.push({ ...HOST, moduleW, ...spec, ...inv });
  for (const a of designs) for (const b of designs) {
    const q = fresh(a);
    send(q, a, b);
    const r = fresh(b);
    for (const k of ['vmp', 'imp', 'isc', 'watt']) assert.ok(Math.abs(q.module[k] - r.module[k]) < 0.0151, `${k} ${q.module[k]} / ${r.module[k]} · ${JSON.stringify([a.moduleW, a.moduleVmp, a.moduleIsc, b.moduleW, b.moduleVmp, b.moduleIsc])}`);
    assert.ok(Math.abs(q.inverter.maxKva - r.inverter.maxKva) <= 1 && q.inverter.acVoltage === r.inverter.acVoltage, `${q.inverter.maxKva} / ${r.inverter.maxKva}`);
  }
});
