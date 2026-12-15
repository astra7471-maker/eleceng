// 도면에서 읽은 배치(구조물의 자리·크기·모듈 수를 받아 그 자리 그대로 계산)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PARAMS,
  clone,
  normalizeParams,
  evaluate,
  summarize,
  applyHostDesign,
  hostExport,
  registerDrawing,
  hasDrawing,
  forgetDrawings,
  drawingMode,
  DRAWING_STRIDE,
} from '../src/engine/index.js';
import { buildLayout } from '../src/engine/layout.js';
import { buildNetwork, placeDevices, ROAD_KINDS } from '../src/engine/devices.js';
import { buildGroups } from '../src/engine/grouping.js';
import { pointInPolygon } from '../src/engine/geometry.js';
import { toDxf } from '../src/ui/exporters.js';

/**
 * 시험용 배치: 구획(cols 개)이 통로(aisle m)를 두고 옆으로 늘어서고, 구획마다 줄 rows 개 × 구조물 perRow 개.
 * skew 는 한 줄 올라갈 때 옆으로 밀리는 정도(dx/dy).
 */
function grid({ cols = 2, rows = 8, perRow = 2, len = 20, depth = 4, pitch = 8, gap = 0.4, aisle = 4, mods = 36, tiers = 2, skew = 0, x = 0, y = 0 } = {}) {
  const t = [];
  const blockW = perRow * len + (perRow - 1) * gap;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      for (let k = 0; k < perRow; k++) t.push(x + c * (blockW + aisle) + k * (len + gap) + skew * r * pitch, y + r * pitch, len, depth, mods, tiers);
    }
  }
  return t;
}

function scenario(t, design = {}) {
  const key = registerDrawing({ v: 1, name: '시험 배치', t });
  const modules = t.filter((_, i) => i % DRAWING_STRIDE === 4).reduce((a, b) => a + b, 0);
  const p = clone(DEFAULT_PARAMS);
  applyHostDesign(p, { dcMWp: (modules * 620) / 1e6, moduleW: 620, modulesPerString: 18, inverterType: 'string', inverterKw: 100, dcAcRatio: 1.2, drawing: key, ...design }, { seedStations: true });
  return { p, key, modules };
}

/** 선분이 구조물(평면 사각형)의 안쪽을 지나가는지: 가장자리에서 margin 안쪽만 본다 */
function crossesTable(seg, T, margin = 0.3) {
  const d = T.d;
  const x0 = T.x0 + margin;
  const x1 = T.x1 - margin;
  const y0 = T.y - d / 2 + margin;
  const y1 = T.y + d / 2 - margin;
  if (x1 <= x0 || y1 <= y0) return false;
  for (let k = 0; k <= 40; k++) {
    const f = k / 40;
    const px = seg[0] + f * (seg[2] - seg[0]);
    const py = seg[1] + f * (seg[3] - seg[1]);
    if (px > x0 && px < x1 && py > y0 && py < y1) return true;
  }
  return false;
}

test('도면 배치: 받은 구조물을 그 자리 그대로 놓고 용량은 도면의 모듈 수에서 나온다', () => {
  const { p, modules } = scenario(grid());
  assert.equal(p.site.mode, 'drawing');
  assert.ok(drawingMode(p));
  const r = evaluate(p);
  assert.equal(r.tables.length, 32);
  assert.deepEqual([r.tables[0].x0, r.tables[0].x1, r.tables[0].y], [0, 20, 0]);
  assert.equal(r.totals.nStrings, modules / 18);
  assert.ok(Math.abs(r.totals.dcKwp - (modules * 620) / 1000) < 1e-6);
  assert.equal(r.site.drawing.modules, modules);
  assert.equal(r.site.drawing.spare, 0);
  assert.equal(summarize(r).errors, 0);
  // 구조물은 모두 둘레 선 안에 있다
  for (const T of r.tables) assert.ok(pointInPolygon((T.x0 + T.x1) / 2, T.y, r.site.poly));
  // 둘레 선은 구조물 끝에서 경계 이격만큼 떨어져 있다
  assert.ok(Math.abs(r.site.bbox.minX - -p.layout.setback) < 1e-6);
  assert.ok(Math.abs(r.site.bbox.minY - (-2 - p.layout.setback)) < 1e-6);
});

test('도면 배치: 같은 줄의 구조물 사이가 넓게 비어 위아래로 이어지면 통로로 잡고, 좁은 틈은 잡지 않는다', () => {
  const { p } = scenario(grid({ cols: 3 }));
  const layout = buildLayout(p);
  const v = layout.routes.paths.filter((q) => q.kind === 'v');
  assert.equal(v.length, 2);
  // 통로의 가운데: 구획 폭 40.4, 통로 4 → 42.4 와 86.8
  assert.deepEqual(v.map((q) => +q.pts[0][0].toFixed(1)).sort((a, b) => a - b), [42.4, 86.8]);
  // 통로는 둘레 선까지 이어진다
  for (const q of v) {
    assert.ok(Math.abs(q.pts[0][1] - layout.bbox.minY) < 1e-6);
    assert.ok(Math.abs(q.pts[q.pts.length - 1][1] - layout.bbox.maxY) < 1e-6);
  }
  // 구획은 통로로 갈린 3개
  assert.equal(layout.drawing.blocks, 3);
  // 빈 폭 4 m 는 도로로 센다(3.5 m 이상)
  assert.ok(v.every((q) => Math.abs(q.w - 4) < 0.01));
  assert.equal(layout.aisleLen, 0);
  assert.ok(Math.abs(layout.roadLen - 2 * (layout.bbox.maxY - layout.bbox.minY)) < 1e-6);
  const r = evaluate(p);
  assert.ok(Math.abs(r.site.roadGrid - layout.roadLen) < 1e-6);
  assert.equal(r.site.aisle, 0);
});

test('도면 배치: 도로변 인버터는 가까운 길까지 짧게만 이어지고, 구조물 줄을 가로질러 반대편으로 나가지 않는다', () => {
  const { p } = scenario(grid({ cols: 3, rows: 12 }));
  p.layout.setback = 12; // 둘레 선이 줄 끝에서 멀게
  const layout = buildLayout(p);
  const net = buildNetwork(layout);
  const { devices } = placeDevices(p, layout, buildGroups(p, layout), net);
  const rows = net.lines.filter((L) => L.kind === 'row');
  assert.ok(rows.length > 0);
  for (const L of rows) assert.ok(L.len <= 12 + 1e-6, `행을 따라 ${L.len.toFixed(1)} m`);
  // 기기는 줄 끝에서 3 m 안쪽(또는 길 위)에 있다
  assert.ok(devices.every((d) => d.li >= 0 || rows.some((L) => Math.abs(L.ay - d.y) < 1e-6)));
  // 어레이 안쪽에 두면 줄을 따라 양쪽으로 나간다
  p.inverter.placement = 'center';
  const net2 = buildNetwork(layout);
  placeDevices(p, layout, buildGroups(p, layout), net2);
  assert.ok(net2.lines.some((L) => L.kind === 'row' && L.len > 30));
});

test('도면 배치: 위아래 줄 사이가 넓게 비어 있으면 동서 도로로 잡는다', () => {
  const t = [...grid({ cols: 1, rows: 5, perRow: 4 }), ...grid({ cols: 1, rows: 5, perRow: 4, y: 5 * 8 + 6 })];
  const { p } = scenario(t);
  const layout = buildLayout(p);
  const h = layout.routes.paths.filter((q) => q.kind === 'h');
  assert.equal(h.length, 1);
  // 아래 묶음의 윗변(34) 과 위 묶음의 아랫변(44) 사이에 놓이고, 양 끝은 둘레 선에 닿는다
  assert.ok(h[0].pts.every((q) => q[1] > 34 && q[1] < 44));
  // 빈 높이 10 m 에서 줄 사이의 보통 틈 4 m 를 뺀 6 m
  assert.ok(Math.abs(h[0].w - 6) < 0.01);
  assert.ok(Math.abs(h[0].pts[0][0] - layout.bbox.minX) < 1e-6);
  assert.ok(Math.abs(h[0].pts[h[0].pts.length - 1][0] - layout.bbox.maxX) < 1e-6);
  assert.equal(layout.drawing.blocks, 2);
  // 통로가 지나가면 도로는 통로에서 갈려 양쪽에 놓이고, 통로와 이어진다
  const two = buildLayout(scenario([...grid({ cols: 2, rows: 5 }), ...grid({ cols: 2, rows: 5, y: 5 * 8 + 6 })]).p);
  assert.equal(two.routes.paths.filter((q) => q.kind === 'h').length, 2);
  assert.equal(two.routes.paths.filter((q) => q.kind === 'v').length, 1);
  assert.equal(two.drawing.blocks, 4);
  const r = evaluate(p);
  assert.equal(summarize(r).errors, 0);
  assert.ok(r.site.roadGrid > 0);
});

test('도면 배치: 줄 끝이 줄마다 밀린 배치(행과 통로가 직각이 아님)에서도 통로를 비스듬히 따라간다', () => {
  const skew = 0.3;
  const { p } = scenario(grid({ cols: 3, rows: 12, aisle: 2.2, skew }));
  const layout = buildLayout(p);
  assert.ok(Math.abs(layout.zones[0].skew - skew) < 1e-6);
  assert.ok(Math.abs(layout.drawing.skew - (Math.atan(skew) * 180) / Math.PI) < 1e-6);
  const v = layout.routes.paths.filter((q) => q.kind === 'v');
  assert.equal(v.length, 2);
  // 통로 선의 기울기가 밀림과 같다
  for (const q of v) {
    const a = q.pts[0];
    const b = q.pts[q.pts.length - 1];
    assert.ok(Math.abs((b[0] - a[0]) / (b[1] - a[1]) - skew) < 1e-6);
  }
  // 어떤 길도 구조물을 가로지르지 않는다
  for (const seg of layout.roadSegs) for (const T of layout.tables) assert.ok(!crossesTable(seg, T), '길이 구조물을 가로지른다');
  assert.equal(layout.drawing.blocks, 3);
  // 기기는 통로나 둘레 곁에 놓이고 결과가 나온다
  const r = evaluate(p);
  assert.equal(summarize(r).errors, 0);
  assert.ok(r.devices.length > 0);
  // 2.2 m 통로는 도로로 세지 않는다
  const x = hostExport(r);
  assert.equal(x.site.roadGridM, 0);
  assert.ok(x.site.aisleM > 150);
});

test('도면 배치: 다른 줄에 막혀 끝나는 통로는 줄 사이 틈을 따라 옆으로 이어진다', () => {
  // 아래 6줄은 2구획(통로 있음), 위 6줄은 통로 없이 이어진 한 구획
  const t = [...grid({ cols: 2, rows: 6 }), ...grid({ cols: 1, rows: 6, perRow: 4, len: 21, gap: 0.4, y: 6 * 8 })];
  const { p } = scenario(t);
  const layout = buildLayout(p);
  const v = layout.routes.paths.filter((q) => q.kind === 'v');
  const h = layout.routes.paths.filter((q) => q.kind === 'h');
  assert.equal(v.length, 1);
  assert.equal(h.length, 1);
  // 이음 선은 6번째 줄(y = 40)과 7번째 줄(y = 48) 사이 틈에 놓인다
  assert.ok(h[0].pts.every((q) => q[1] > 42 && q[1] < 46));
  for (const seg of layout.roadSegs) for (const T of layout.tables) assert.ok(!crossesTable(seg, T));
  // 도로망은 하나로 이어져 있다
  const net = buildNetwork(layout);
  const { dist } = net.dijkstra(0);
  for (const id of net.nodesOn(ROAD_KINDS)) assert.ok(Number.isFinite(dist[id]));
});

test('도면 배치: 멀리 떨어진 구역은 둘레를 따로 두르고 선 하나로 잇는다', () => {
  const t = [...grid({ cols: 2, rows: 6 }), ...grid({ cols: 1, rows: 4, x: 300, y: 20 })];
  const { p } = scenario(t);
  const r = evaluate(p);
  assert.equal(r.site.drawing.zones, 2);
  assert.equal(r.site.more.length, 1);
  assert.equal(r.site.links.length, 1);
  assert.equal(summarize(r).errors, 0);
  // 부지 면적은 두 둘레의 합(둘을 한꺼번에 감싼 넓이가 아니다)
  const whole = (r.site.bbox.maxX - r.site.bbox.minX) * (r.site.bbox.maxY - r.site.bbox.minY);
  assert.ok(r.site.area < 0.6 * whole);
  // 구역마다 기기가 있고, 케이블이 모두 수배전반까지 이어진다
  const xs = r.devices.map((d) => d.x);
  assert.ok(xs.some((x) => x < 150) && xs.some((x) => x > 250));
  assert.ok(Number.isFinite(summarize(r).kmLv) && summarize(r).kmLv > 0);
  for (const f of r.feeders) assert.ok(Number.isFinite(f.len ?? f.length ?? 0));
});

test('도면 배치: 구조물의 모듈 수가 스트링의 배수가 아니어도 구역 안에서 이어 센다', () => {
  // 구조물 하나에 30장, 스트링은 20장: 두 구조물에 세 스트링
  const { p, modules } = scenario(grid({ cols: 1, rows: 6, perRow: 2, mods: 30 }), { modulesPerString: 20 });
  const r = evaluate(p);
  assert.equal(r.totals.nStrings, modules / 20);
  assert.equal(r.site.drawing.spare, 0);
  const per = r.tables.map((T) => T.n);
  assert.ok(per.every((n) => n === 1 || n === 2));
  assert.equal(per.reduce((a, b) => a + b, 0), modules / 20);
  // 스트링에 넣지 못하는 모듈이 많으면 알린다
  const odd = scenario(grid({ cols: 2, rows: 2, perRow: 1, mods: 25 }), { modulesPerString: 18 });
  const r2 = evaluate(odd.p);
  assert.notEqual(r2.site.drawing.spare, 0);
  // 구획이 여럿이고 구조물 모듈 수가 들쭉날쭉해도, 구역마다 남는 모듈은 스트링 하나에 못 미치고 도면보다 많이 세지 않는다
  const mixed = grid({ cols: 4, rows: 9, perRow: 1 }).map((v, i) => (i % 6 === 4 ? 7 + ((i * 13) % 5) : v));
  const { p: p3, modules: m3 } = scenario(mixed, { modulesPerString: 26 });
  const d3 = evaluate(p3).site.drawing;
  assert.equal(d3.zones, 1);
  assert.equal(d3.strings, Math.floor(m3 / 26));
  assert.ok(d3.spare >= 0 && d3.spare < 26);
  assert.ok(r2.warnings.some((w) => /스트링당/.test(w.text)));
});

test('도면 배치: 인버터 배치 방식·센트럴 인버터·단위 발전소에서도 계산된다', () => {
  const t = grid({ cols: 3, rows: 14, perRow: 3 });
  for (const placement of ['roadside', 'center', 'auto', 'station']) {
    const { p } = scenario(t);
    p.inverter.placement = placement;
    const r = evaluate(p);
    assert.equal(summarize(r).errors, 0, placement);
    assert.ok(summarize(r).kmDcString > 0, placement);
  }
  const central = scenario(t, { inverterType: 'central', inverterKw: 1000 });
  assert.equal(summarize(evaluate(central.p)).errors, 0);
  const plants = scenario(t, { plants: 2 });
  const r = evaluate(plants.p);
  assert.equal(summarize(r).errors, 0);
  assert.equal(r.stations.length, 2);
  // 대수를 정해 주면 그 대수대로
  const fixed = scenario(t, { inverters: 7 });
  assert.equal(evaluate(fixed.p).devices.length, 7);
});

test('도면 배치: 견적기로 내보내는 값에 도면 요약이 들어가고, 도면을 빼면 예전 배치로 돌아간다', () => {
  const { p, key, modules } = scenario(grid({ cols: 2, rows: 10 }));
  const x = hostExport(evaluate(p));
  assert.equal(x.site.mode, 'drawing');
  assert.equal(x.site.drawing.key, key);
  assert.equal(x.site.drawing.modules, modules);
  assert.equal(x.site.drawing.tables, 40);
  assert.equal(x.site.rowPitch, 8);
  // 어레이가 차지하는 면적 = 구조물 길이 × 줄 간격의 합
  assert.ok(Math.abs(x.site.arrayM2 - 40 * 20 * 8) < 1e-6);
  assert.ok(x.site.areaM2 > x.site.arrayM2);
  // 도면이 바뀌면 손으로 옮긴 수배전반은 지운다
  p.station.overrides = { 0: [1, 2] };
  const other = registerDrawing({ v: 1, t: grid({ cols: 1, rows: 4 }) });
  applyHostDesign(p, { drawing: other });
  assert.deepEqual(p.station.overrides, {});
  assert.equal(p.site.drawing, other);
  applyHostDesign(p, { drawing: '' });
  assert.equal(p.site.mode, 'auto');
  assert.equal(p.site.drawing, '');
  assert.equal(hostExport(evaluate(p)).site.drawing, null);
  // 직접 그린 부지를 쓰던 안은 도면을 빼면 그 부지로 돌아간다
  const own = clone(DEFAULT_PARAMS);
  Object.assign(own.site, { mode: 'polygon', polygon: [[0, 0], [900, 0], [900, 700], [0, 700]] });
  applyHostDesign(own, { drawing: other });
  assert.equal(own.site.mode, 'drawing');
  assert.equal(normalizeParams(clone(own)).site.back, 'polygon');
  applyHostDesign(own, { drawing: '' });
  assert.equal(own.site.mode, 'polygon');
  assert.equal(own.site.polygon.length, 4);
  // 도면 자료가 없어져도 마찬가지
  applyHostDesign(own, { drawing: other });
  forgetDrawings();
  assert.equal(normalizeParams(clone(own)).site.mode, 'polygon');
});

test('도면 배치: 용량이 크게 달라지면 수배전반 수를 다시 잡고, 그대로면 골라 둔 수를 지킨다', () => {
  const t = grid({ cols: 3, rows: 14, perRow: 3 }); // 126 × 36 장
  const key = registerDrawing({ v: 1, t });
  const mwp = (126 * 36 * 620) / 1e6;
  const p = clone(DEFAULT_PARAMS);
  const design = { moduleW: 620, modulesPerString: 18, inverterType: 'string', inverterKw: 100, dcAcRatio: 1, stationMva: 2 };
  applyHostDesign(p, { ...design, dcMWp: 40 }, { seedStations: true });
  assert.equal(p.station.count, 20);
  applyHostDesign(p, { ...design, dcMWp: mwp, drawing: key });
  assert.equal(p.station.count, 2); // 2.81 MW ÷ 2 MVA
  p.station.count = 3;
  applyHostDesign(p, { ...design, dcMWp: mwp, drawing: '' });
  assert.equal(p.station.count, 3); // 용량이 그대로
  applyHostDesign(p, { ...design, dcMWp: mwp, drawing: key });
  assert.equal(p.station.count, 3);
  applyHostDesign(p, { ...design, dcMWp: 40, drawing: '' });
  assert.equal(p.station.count, 20);
});

test('도면 배치: 자료가 없거나 쓸 수 없으면 자동 배치로 계산한다', () => {
  assert.equal(registerDrawing(null), '');
  assert.equal(registerDrawing({ v: 1, t: [] }), '');
  assert.equal(registerDrawing({ v: 1, t: [0, 0, NaN, 4, 36, 2, 0, 0, 20, 0, 36, 2] }), '');
  const p = clone(DEFAULT_PARAMS);
  p.site.mode = 'drawing';
  p.site.drawing = 'd00000000';
  const n = normalizeParams(p);
  assert.equal(n.site.mode, 'auto');
  assert.equal(n.site.drawing, '');
  // 등록해 둔 도면은 이름표로 다시 쓸 수 있고, 지우면 못 쓴다
  const key = registerDrawing({ v: 1, t: grid() });
  assert.ok(hasDrawing(key));
  assert.equal(registerDrawing({ v: 1, t: grid() }), key);
  p.site.mode = 'drawing';
  p.site.drawing = key;
  assert.equal(normalizeParams(p).site.mode, 'drawing');
  forgetDrawings();
  assert.ok(!hasDrawing(key));
  assert.equal(normalizeParams(p).site.mode, 'auto');
});

test('도면 배치: 바탕 선은 풀어서 그림에만 싣고, 모양이 맞지 않는 것은 버린다', () => {
  const t = grid({ cols: 2, rows: 6, perRow: 2 });
  const bg = [[-100, 50, 0, 600, 1200, 0], [10, 20], [1, 2, 3], 'x', [0, 0, 'a', 1], [5, 5, 10, 0]];
  const key = registerDrawing({ v: 1, t, bg, tf: [1000, 2000, Math.PI / 2, 1000] });
  const p = clone(DEFAULT_PARAMS);
  applyHostDesign(p, { dcMWp: 1, moduleW: 620, modulesPerString: 18, inverterType: 'string', inverterKw: 100, dcAcRatio: 1.2, drawing: key }, { seedStations: true });
  const r = evaluate(p);
  assert.deepEqual(r.site.drawing.bg.map((q) => Array.from(q)), [[-10, 5, -10, 65, 110, 65], [0.5, 0.5, 1.5, 0.5]]);
  assert.deepEqual(r.site.drawing.tf, [1000, 2000, Math.PI / 2, 1000]);
  // 물량 내보내기에는 그림용 자료를 싣지 않는다
  const x = hostExport(r);
  assert.equal(x.site.drawing.key, key);
  assert.ok(!('bg' in x.site.drawing) && !('tf' in x.site.drawing));
  // 선이 없어도, 되돌리는 값이 잘못되어도 계산은 된다
  const k2 = registerDrawing({ v: 1, t, tf: [1, 2, 3, 0] });
  applyHostDesign(p, { drawing: k2 });
  const r2 = evaluate(p);
  assert.deepEqual([r2.site.drawing.bg, r2.site.drawing.tf], [[], null]);
});

test('DXF: 도면에서 읽은 배치는 그 도면의 좌표·단위·각으로 되돌려 적는다', () => {
  const t = grid({ cols: 2, rows: 6, perRow: 2 });
  const read = (text) => {
    const v = text.split('\r\n');
    const out = [];
    for (let i = 0; i + 1 < v.length; i += 2) {
      if (v[i] === '0') out.push({ type: v[i + 1] });
      else if (out.length) out[out.length - 1][v[i]] = v[i + 1];
    }
    return out;
  };
  const make = (tf) => {
    const key = registerDrawing({ v: 1, t, tf });
    const p = clone(DEFAULT_PARAMS);
    applyHostDesign(p, { dcMWp: 1, moduleW: 620, modulesPerString: 18, inverterType: 'string', inverterKw: 100, dcAcRatio: 1.2, drawing: key }, { seedStations: true });
    const r = evaluate(p);
    return { r, e: read(toDxf(r, true)) };
  };
  const plain = make(undefined);
  const firstTable = plain.e.find((q) => q.type === 'LINE' && q['8'] === 'TABLE');
  assert.deepEqual([firstTable['10'], firstTable['20'], firstTable['11'], firstTable['21']].map(Number), [0, -2, 20, -2]);
  // 90° 돌아간 mm 도면: (x, y) → (X − 1000·y, Y + 1000·x)
  const turned = make([50000, 70000, Math.PI / 2, 1000]);
  const q = turned.e.find((z) => z.type === 'LINE' && z['8'] === 'PV_TABLE');
  assert.deepEqual([q['10'], q['20'], q['11'], q['21']].map(Number), [52000, 70000, 52000, 90000]);
  assert.ok(turned.e.filter((z) => z['8']).every((z) => z['8'].startsWith('PV_')));
  const label = turned.e.find((z) => z.type === 'TEXT' && z['1'] === 'S/S');
  assert.equal(Number(label['50']), 90);
  assert.equal(Number(label['40']), 6000);
  assert.equal(plain.e.filter((z) => z.type === 'LINE').length, turned.e.filter((z) => z.type === 'LINE').length);
});

test('도면 배치: 인버터 대수가 정해져 있으면 구역마다 부담이 고르게 나누고, 한 대에 몰리면 알린다', () => {
  // 멀리 떨어진 구역 셋: 스트링 48 · 24 · 8 개(구조물 하나에 2 스트링)
  const t = [
    ...grid({ cols: 1, rows: 12, perRow: 2 }),
    ...grid({ cols: 1, rows: 6, perRow: 2, x: 200 }),
    ...grid({ cols: 1, rows: 2, perRow: 2, x: 400 }),
  ];
  const run = (inverters) => {
    const { p } = scenario(t, { dcAcRatio: 1, inverterKw: 90, inverters }); // 한 대에 스트링 8개(89 kWp)
    return evaluate(p);
  };
  const per = (r) => {
    const zone = (d) => (d.x < 150 ? 0 : d.x < 350 ? 1 : 2);
    const out = [[], [], []];
    for (const d of r.devices) out[zone(d)].push(d.strings);
    return out.map((z) => z.sort((a, b) => b - a));
  };
  assert.deepEqual(per(run(0)).map((z) => z.length), [6, 3, 1]);
  // 열 대면 정격에 꼭 맞게
  const even = run(10);
  assert.deepEqual(per(even), [[8, 8, 8, 8, 8, 8], [8, 8, 8], [8]]);
  assert.ok(!even.warnings.some((w) => /한 대에 최대/.test(w.text)));
  // 여섯 대면 가장 많이 걸린 대의 부담이 가장 작아지게 3 · 2 · 1 대로(최대 16 스트링)
  const few = run(6);
  assert.deepEqual(per(few).map((z) => z.length), [3, 2, 1]);
  assert.equal(Math.max(...few.devices.map((d) => d.strings)), 16);
  const w = few.warnings.find((x) => /한 대에 최대/.test(x.text));
  assert.ok(w && /떨어진 구역 3곳에 인버터 6대/.test(w.text) && /10대가 필요/.test(w.text), w && w.text);
});
