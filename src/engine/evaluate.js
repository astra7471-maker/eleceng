// 시나리오 하나를 끝까지 계산한다.
// 배치 → 스트링 묶음 → 현장 기기 → 수배전반 → 케이블 경로 → 트렌치 점유 → 굵기 → 물량·손실·비용

import { BUS_MAX_A } from './apart.js';
import { buildLayout } from './layout.js';
import { buildGroups, stringsPerDevice } from './grouping.js';
import { buildAnchors, placeStations } from './stations.js';
import { rowAccess, snapToRoad, substationTarget } from './devices.js';
import { designFeeders } from './mv.js';
import {
  CABLE_CATEGORIES,
  ampacityOf,
  circuitPerformance,
  familyOf,
  groupFactor,
  hasPriceOverride,
  installOf,
  lossValuePerW,
  metalKgPerM,
  mvName,
  parallelFactor,
  priceBookEntry,
  resistanceAt,
  shortCircuitMinSize,
  sizeChain,
  sizeCircuit,
  trenchBanks,
  unitPrice,
} from './cables.js';
import { normalizeParams } from './defaults.js';

export const CATEGORY_ORDER = ['dcString', 'dcMain', 'lv', 'mv'];

/**
 * 쓸 수 있는 굵기 종류 수를 제한한다(자재·시공 표준화).
 * 회로마다 필요한 최소 굵기는 이미 정해져 있으므로, 굵기를 몇 종류만 남기고 나머지 회로는
 * 남긴 굵기 중 바로 위 것으로 올린다. 어떤 굵기를 남길지는 케이블비(경제 굵기 모드면 손실비 포함)가
 * 가장 작아지도록 동적계획법으로 고른다.
 * @param list 회로 목록. 각 항목의 e(고른 굵기)를 바꿔 놓는다.
 * @param G {{spec, fam, ctx}} 케이블 구분 설정
 */
function standardize(list, G, tempC) {
  const K = Math.round(G.spec.maxSizes || 0);
  if (!(K > 0)) return;
  const ok = list.filter((q) => q.e.okAmp && q.e.okVd);
  const sizes = Array.from(new Set(ok.map((q) => q.e.s))).sort((a, b) => a - b);
  const m = sizes.length;
  if (m <= K) return;
  const idx = new Map(sizes.map((s, i) => [s, i]));
  const meters = new Float64Array(m);
  const lossCoef = new Float64Array(m); // 손실(W) = lossCoef × 도체저항(Ω/km)
  const econ = G.spec.mode === 'econ';
  for (const q of ok) {
    const i = idx.get(q.e.s);
    const k = q.c.kind === 'dc' ? 2 : 3;
    meters[i] += (k * q.e.n * q.oneWay + q.extra) * q.count;
    lossCoef[i] += (q.count * k * q.c.I * q.c.I * q.c.L) / 1000 / q.e.n;
  }
  const price = sizes.map((s) => G.ctx.price(s));
  const R = sizes.map((s) => resistanceAt(G.fam.sizes.find((z) => z.s === s).r20, G.fam.material, tempC));
  // i..j 번째 굵기를 쓰던 회로를 모두 j 번째 굵기로 통일했을 때의 비용
  const group = (i, j) => {
    let c = 0;
    for (let t = i; t <= j; t++) c += meters[t] * price[j] + (econ ? lossCoef[t] * R[j] * G.ctx.lossValue : 0);
    return c;
  };
  // dp[j][k] = 0..j 번째 굵기를 k 종류로 덮는 최소 비용 (j 번째 굵기는 반드시 남긴다)
  const dp = Array.from({ length: m }, () => new Float64Array(K + 1).fill(Infinity));
  const from = Array.from({ length: m }, () => new Int32Array(K + 1).fill(-1));
  for (let j = 0; j < m; j++) {
    dp[j][1] = group(0, j);
    for (let k = 2; k <= K; k++) {
      for (let i = 0; i < j; i++) {
        const v = dp[i][k - 1] + group(i + 1, j);
        if (v < dp[j][k]) {
          dp[j][k] = v;
          from[j][k] = i;
        }
      }
    }
  }
  let bestK = 1;
  for (let k = 2; k <= K; k++) if (dp[m - 1][k] < dp[m - 1][bestK]) bestK = k;
  const keep = new Array(m).fill(false);
  for (let j = m - 1, k = bestK; j >= 0 && k >= 1; k--) {
    keep[j] = true;
    j = from[j][k];
  }
  const topOf = new Array(m);
  let top = m - 1;
  for (let j = m - 1; j >= 0; j--) {
    if (keep[j]) top = j;
    topOf[j] = top;
  }
  for (const q of ok) {
    const t = sizes[topOf[idx.get(q.e.s)]];
    if (t !== q.e.s) q.e = sizeCircuit(q.c, G.fam, { ...q.spec, mode: 'fixed', size: t }, G.ctx);
  }
}

function memo(cache, kind, key, limit, fn) {
  if (!cache) return fn();
  const m = cache[kind] || (cache[kind] = new Map());
  if (m.has(key)) {
    const v = m.get(key);
    m.delete(key);
    m.set(key, v);
    return v;
  }
  const v = fn();
  m.set(key, v);
  while (m.size > limit) m.delete(m.keys().next().value);
  return v;
}

function emptyStat() {
  return { circuits: 0, circuitLen: 0, cableLen: 0, lossW: 0, vdMax: 0, vdSum: 0, failAmp: 0, failVd: 0, cost: 0, cuKg: 0, alKg: 0, gfMin: 1, gfSum: 0, inBankMax: 0 };
}

function emptyTrench() {
  return { dc: 0, lv: 0, mv: 0, total: 0, route: 0, lvRoute: 0, mvRoute: 0, shared: 0, maxDc: 0, maxLv: 0, maxMv: 0, maxLines: 0 };
}

/**
 * @param input 시나리오 파라미터(일부만 줘도 됨)
 * @param cache 단계별 결과를 재사용할 객체. 같은 객체를 계속 넘기면 스윕·최적화가 빨라진다.
 */
export function evaluate(input, cache = null) {
  const t0 = Date.now();
  const p = normalizeParams(input);
  const warnings = [];
  const cab = p.cables;
  const grp = cab.grouping;
  const isCentral = p.inverter.type === 'central';
  const atStation = !isCentral && p.inverter.placement === 'station';

  const kL = JSON.stringify([
    p.site.mode,
    p.site.aspect,
    p.site.mode === 'polygon' ? p.site.polygon : null,
    p.site.mode === 'polygon' ? p.site.holes : null,
    p.site.mode === 'drawing' ? p.site.drawing : null,
    p.site.capToTarget,
    p.layout,
    p.station.plants,
    p.module.watt,
    p.module.length,
    p.module.width,
    p.table,
  ]);
  const layout = memo(cache, 'layout', kL, 6, () => buildLayout(p));
  const dims = layout.dims;
  const tables = layout.tables;
  const drawn = layout.drawing || null; // 도면에서 읽은 배치면 그 요약

  const stat = {};
  for (const c of CATEGORY_ORDER) stat[c] = emptyStat();

  if (tables.length === 0) {
    warnings.push({ level: 'error', text: '부지에 구조물이 하나도 들어가지 않습니다. 부지를 키우거나 이격 거리·행 간격을 줄이세요.' });
    return finish({ devices: [], stations: [], feeders: [], mvSegs: [], boq: [], trench: emptyTrench() });
  }
  if (drawn && !(layout.strings > 0)) {
    warnings.push({ level: 'error', text: `도면의 구조물에 스트링(${p.table.modulesPerString}장)을 하나도 채우지 못합니다. 스트링당 모듈 수를 확인하세요.` });
    return finish({ devices: [], stations: [], feeders: [], mvSegs: [], boq: [], trench: emptyTrench() });
  }
  if (!drawn && dims.tableDepth > p.layout.rowPitch) {
    warnings.push({ level: 'warn', text: `행 간격 ${p.layout.rowPitch} m 가 구조물 투영 폭 ${dims.tableDepth.toFixed(1)} m 보다 좁아 행이 겹칩니다.` });
  }

  const kG = kL + JSON.stringify([p.inverter.type, isCentral ? p.inverter.combinerStrings : [p.inverter.ratedKw, p.inverter.dcAcRatio, p.inverter.count]]);
  const grouping = memo(cache, 'groups', kG, 6, () => buildGroups(p, layout));

  // ── 케이블 구분별 설정과 기준 회로 ────────────────────────────────
  const lossVal = lossValuePerW(p.econ);
  const specOf = (cat) => {
    const spec = { ...cab[cat] };
    const fam = familyOf(spec.family, cat);
    spec.install = installOf(fam, spec.install);
    return { spec, fam, ctx: { tempC: cab.tempC, lossValue: lossVal, price: (s) => unitPrice(fam, s, p.econ, cab.priceOverrides, cab.priceBook) } };
  };
  const colCat = isCentral ? 'dcMain' : 'lv';
  const DC = specOf('dcString');
  const COL = specOf(colCat);
  const MV = specOf('mv');
  const Vdc = p.table.modulesPerString * p.module.vmp; // 배치(layout)는 Vmp 와 무관하게 기억해 두므로, 스트링 전압은 거기 담지 않고 여기서 구한다
  const Idc = p.module.imp;
  const IdcDesign = 1.25 * p.module.isc;
  const Iac = (p.inverter.maxKva * 1000) / (Math.sqrt(3) * p.inverter.acVoltage);
  const colCircuit = (strings, L) =>
    isCentral
      ? { I: strings * Idc, Idesign: 1.25 * strings * p.module.isc, L, V: Vdc, kind: 'dc' }
      : { I: Iac, Idesign: Iac * (COL.spec.margin || 1), L, V: p.inverter.acVoltage, kind: 'ac3', pf: 1 };
  const asMin = (spec) => ({ ...spec, mode: spec.mode === 'fixed' ? 'fixed' : 'min' });

  // 길이 1 m 기준 회로: 허용전류로 정해지는 최소 굵기와 그때의 m 당 전압강하·손실·단가.
  // 인버터 위치 최적화와 군집의 '긴 회로 벌점'에 쓴다.
  const gNominal = grp.auto ? groupFactor(colCat, Math.min(grp.lvPerTrench, 4), grp.spacing, COL.spec.install) : 1;
  const colPick = sizeCircuit(colCircuit(grouping.K, 1), COL.fam, { ...asMin(COL.spec), derate: COL.spec.derate * gNominal }, COL.ctx);
  const dcPick = sizeCircuit({ I: Idc, Idesign: IdcDesign, L: 1, V: Vdc, kind: 'dc' }, DC.fam, asMin(DC.spec), DC.ctx);
  const lossInc = p.econ.includeLoss ? lossVal : 0;
  const inst = p.econ.install;
  const instDc = inst.include ? inst.dcPerM : 0;
  const instCol = inst.include ? inst.lvPerM : 0;
  const unit = {
    // 스트링 1회로의 경로를 1 m 늘릴 때 드는 비용 (왕복 2가닥의 자재·포설 + 손실)
    dcPerM: (2 * (dcPick.unitPrice + instDc) + dcPick.lossW * lossInc) * cab.slack,
    // 집전 회로 1 m 의 비용 (도체 수 × 병렬의 자재·포설 + 손실) + 그 회로만을 위한 트렌치 1 m
    colPerM: (CABLE_CATEGORIES[colCat].conductors * colPick.n * (colPick.unitPrice + instCol) + colPick.lossW * lossInc) * cab.slack + (p.econ.includeTrench ? p.econ.trenchCost : 0),
  };

  // 비용 최적 위치는 1 m 당 비용에 따라 달라지므로 그 값을 그대로 열쇠에 넣는다(어림하면 단가를 조금 고쳤을 때 앞서 고른 위치가 남는다)
  const placeKey = p.inverter.placement === 'center' ? 'c' : p.inverter.placement === 'auto' ? `a${unit.dcPerM}_${unit.colPerM}` : 'r';
  const kA = `${kG}|${placeKey}`;
  const anchors = memo(cache, 'anchors', kA, 8, () => buildAnchors(p, layout, grouping, unit));

  // 수배전반까지 가는 케이블(집중 배치면 DC 스트링, 아니면 집전 케이블)이 허용전류로 정한
  // 최소 굵기 그대로 갈 수 있는 한계 길이. 이보다 길면 전압강하 때문에 굵기가 길이에 비례해
  // 커지므로, 군집을 나눌 때 긴 회로에 벌점을 준다.
  const kneePick = atStation ? dcPick : colPick;
  const kneeSpec = atStation ? DC.spec : COL.spec;
  const knee = kneePick.vdPct > 0 ? Math.min(2000, Math.max(30, (kneeSpec.vdLimit / kneePick.vdPct - kneeSpec.endAllow) / cab.slack)) : 300;
  const kneeKey = Math.round(knee / 10);
  const kS = `${kA}|${p.station.count}|${p.station.balanceTol}|${p.station.plants}|${kneeKey}`;
  const st = memo(cache, 'stations', kS, 96, () => placeStations(p, anchors, kneeKey * 10));

  // 도로 길이: 남북·동서 도로(부지 안쪽 구간)의 합과 부지 둘레(외곽 도로·울타리가 놓이는 선)
  const roads = { grid: 0, perim: 0, aisle: 0 };
  if (layout.roadLen != null) {
    // 도면 배치: 빈 폭이 넓은 길만 도로로 세고, 구조물 사이의 좁은 통로는 따로 센다
    roads.grid = layout.roadLen;
    roads.aisle = layout.aisleLen;
  } else {
    for (const L of anchors.net.lines) if (L.kind === 'v' || L.kind === 'h') roads.grid += L.len;
  }
  if (layout.perim != null) roads.perim = layout.perim; // 도면 배치: 구역마다의 둘레를 더한 값
  else {
    for (let i = 0; i < layout.poly.length; i++) {
      const a = layout.poly[i];
      const b = layout.poly[(i + 1) % layout.poly.length];
      roads.perim += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
  }

  // 이후 단계는 그래프에 노드를 더 걸기 때문에 복사본에서 작업한다.
  const net = anchors.net.clone();
  const subT = substationTarget(p.mv.substation, layout);
  const sub = snapToRoad(net, subT[0], subT[1]);

  const N = st.N;
  const stations = [];
  for (let s = 0; s < N; s++) {
    let node = st.loc[s];
    let manual = false;
    const ov = p.station.overrides[s];
    if (Array.isArray(ov) && ov.length === 2 && Number.isFinite(ov[0]) && Number.isFinite(ov[1])) {
      node = snapToRoad(net, ov[0], ov[1]).node;
      manual = true;
    }
    stations.push({ id: s, node, x: net.nx[node], y: net.ny[node], manual, devs: [], strings: 0, kwp: 0, kwAc: 0, kva: 0, colLen: 0, vdMv: 0, feeder: -1, order: -1 });
  }

  const nDev = anchors.devices.length;
  const devices = new Array(nDev);
  for (let i = 0; i < nDev; i++) {
    const a = anchors.devices[i];
    const s = st.assign[i];
    const S = stations[s];
    const kwp = a.strings * dims.stringKwp;
    const kwAc = isCentral ? kwp / p.inverter.dcAcRatio : p.inverter.ratedKw;
    const kva = isCentral ? kwAc : p.inverter.maxKva;
    devices[i] = {
      id: i,
      x: atStation ? S.x : a.x,
      y: atStation ? S.y : a.y,
      ax: a.x,
      ay: a.y,
      li: a.li,
      node: a.node,
      strings: a.strings,
      kwp,
      kwAc,
      kva,
      station: s,
      cell: a.cell,
      tables: a.tables,
      vdDc: 0,
      dcLen: 0,
      dcMax: 0,
      vdCol: 0,
      colLen: 0,
      colSize: 0,
      colN: 0,
      colI: 0,
      colGroup: 1,
      colGf: 1,
    };
    S.devs.push(i);
    S.strings += a.strings;
    S.kwp += kwp;
    S.kwAc += kwAc;
    S.kva += kva;
  }
  // 인버터를 모듈 용량보다 훨씬 많이 넣은 경우(무효전력 여유로 대수를 늘린 단지): 내보내는 전력은 모듈 용량을 넘지 않으므로
  // 수배전반과 내부망이 받는 피상전력은 모듈 용량 × (최대 피상전력 ÷ 정격)까지로 본다. 대수가 모듈 용량에 맞으면 그대로다.
  if (!isCentral && p.inverter.ratedKw > 0) {
    const ratio = p.inverter.maxKva / p.inverter.ratedKw;
    for (const S of stations) if (S.kwAc > S.kwp * 1.05) S.kva = Math.min(S.kva, S.kwp * ratio);
  }

  const sd = stations.map((S) => net.dijkstra(S.node));
  const subD = net.dijkstra(sub.node);
  const nNodes = net.nodeCount;

  // 도로망 간선별 포설 회선 수 (저감계수, 트렌치 물량, 배선도 굵기 표시에 쓴다)
  const use = new Map();
  const edge = (a, b) => {
    const key = a < b ? a * nNodes + b : b * nNodes + a;
    let e = use.get(key);
    if (!e) {
      e = { a, b, len: Math.hypot(net.nx[a] - net.nx[b], net.ny[a] - net.ny[b]), dc: 0, lv: 0, mv: 0, pa: 0, pb: 0 };
      use.set(key, e);
    }
    return e;
  };
  const walk = (dj, node, fn) => {
    let u = node;
    let guard = nNodes + 1;
    while (dj.prev[u] >= 0 && guard-- > 0) {
      const v = dj.prev[u];
      fn(u, v);
      u = v;
    }
  };

  const boq = new Map();
  const book = (cat, fam, e, oneWay, extra, count, gf = 1, inBank = 1) => {
    const k = CABLE_CATEGORIES[cat].conductors;
    const cableLen = (k * e.n * oneWay + extra) * count;
    const sc = stat[cat];
    sc.circuits += count;
    sc.circuitLen += oneWay * count;
    sc.cableLen += cableLen;
    sc.lossW += e.lossW * count;
    sc.vdSum += e.vdPct * count;
    sc.gfSum += gf * count;
    if (gf < sc.gfMin) sc.gfMin = gf;
    if (inBank > sc.inBankMax) sc.inBankMax = inBank;
    if (e.vdPct > sc.vdMax) sc.vdMax = e.vdPct;
    if (!e.okAmp) sc.failAmp += count;
    if (!e.okVd) sc.failVd += count;
    const key = `${cat}|${fam.id}|${e.s}|${e.n}`;
    let r = boq.get(key);
    if (!r) {
      r = { cat, family: fam.id, type: fam.short, label: fam.label, material: fam.material, size: e.s, parallel: e.n, circuits: 0, circuitLen: 0, cableLen: 0, unitPrice: e.unitPrice };
      boq.set(key, r);
    }
    r.circuits += count;
    r.circuitLen += oneWay * count;
    r.cableLen += cableLen;
  };

  // 회로를 먼저 모아 두었다가, 굵기 종류 수 제한을 적용한 뒤 한꺼번에 집계한다.
  const pending = { dcString: [], col: [], mv: [] };

  // ── DC 스트링 케이블 ─────────────────────────────────────────────
  const ret = DC.spec.returnRun ? dims.stringSpan : 0;
  const dcPolys = []; // 어레이 안 경로 [x1,y1,x2,y2,x3,y3]
  const dcRows = []; // 집중 배치: 행을 따라 도로까지 [x1,y1,x2,y2]
  const dcPartials = []; // 집중 배치: 도로 진입점 ~ 첫 노드 [x1,y1,x2,y2,count]
  const dcInject = stations.map(() => new Map());
  for (let i = 0; i < nDev; i++) {
    const dev = devices[i];
    const dj = sd[dev.station];
    for (const m of dev.tables) {
      const T = tables[m.t];
      let route;
      if (!atStation) {
        const xt = dev.ax <= T.x0 ? T.x0 : dev.ax >= T.x1 ? T.x1 : dev.ax;
        // 기기가 비스듬한 외곽선 위에 있으면, 행을 따라 그 외곽선까지 나간 뒤 외곽선을 따라간다.
        let along = null;
        if (dev.li >= 0) {
          const acc = rowAccess(anchors.crossAt(T.y), T.x0, T.x1);
          const c = dev.ax <= (T.x0 + T.x1) / 2 ? acc.west : acc.east;
          if (c && c.li === dev.li) along = c;
        }
        if (along) {
          route = Math.abs(xt - along.x) + Math.hypot(along.x - dev.ax, T.y - dev.ay);
          dcPolys.push(xt, T.y, along.x, T.y, dev.ax, dev.ay);
        } else {
          route = Math.abs(xt - dev.ax) + Math.abs(T.y - dev.ay);
          dcPolys.push(xt, T.y, dev.ax, T.y, dev.ax, dev.ay);
        }
      } else {
        const acc = rowAccess(anchors.crossAt(T.y), T.x0, T.x1);
        const w = net.distAt(dj.dist, acc.west.li, acc.west.t);
        const e = net.distAt(dj.dist, acc.east.li, acc.east.t);
        const Lw = T.x0 - acc.west.x + w.d;
        const Le = acc.east.x - T.x1 + e.d;
        const west = Lw <= Le;
        const hit = west ? w : e;
        const ac = west ? acc.west : acc.east;
        route = west ? Lw : Le;
        dcRows.push(west ? T.x0 : T.x1, T.y, ac.x, T.y);
        if (hit.ext > 1e-6 && hit.a !== hit.b) {
          dcPartials.push(ac.x, T.y, net.nx[hit.via], net.ny[hit.via], m.n);
          const ed = edge(hit.a, hit.b);
          if (hit.via === ed.a) ed.pa = Math.max(ed.pa, hit.ext);
          else ed.pb = Math.max(ed.pb, hit.ext);
        }
        const inj = dcInject[dev.station];
        inj.set(hit.via, (inj.get(hit.via) || 0) + m.n);
      }
      if (!Number.isFinite(route)) continue;
      const oneWay = route * cab.slack + DC.spec.endAllow;
      const c = { I: Idc, Idesign: IdcDesign, L: oneWay + ret / 2, V: Vdc, kind: 'dc' };
      pending.dcString.push({ c, spec: DC.spec, e: sizeCircuit(c, DC.fam, DC.spec, DC.ctx), oneWay, extra: ret, count: m.n, gf: 1, inBank: 1, dev });
      dev.dcLen += oneWay * m.n;
      if (oneWay > dev.dcMax) dev.dcMax = oneWay;
    }
  }
  if (atStation) {
    for (let s = 0; s < N; s++) {
      for (const [node, f] of dcInject[s]) walk(sd[s], node, (u, v) => (edge(u, v).dc += f));
    }
  }
  standardize(pending.dcString, DC, cab.tempC);
  for (const q of pending.dcString) {
    book('dcString', DC.fam, q.e, q.oneWay, q.extra, q.count);
    if (q.e.vdPct > q.dev.vdDc) q.dev.vdDc = q.e.vdPct;
  }

  // ── 집전 케이블: 인버터→변압기(저압 AC) 또는 접속반→인버터(DC 간선) ──
  // 1) 경로를 먼저 모두 깔아 간선별 회선 수를 센다.
  const stationEdges = stations.map(() => new Map());
  const colRoute = new Float64Array(nDev).fill(NaN);
  let unreachable = 0;
  if (!atStation) {
    for (let i = 0; i < nDev; i++) {
      const dev = devices[i];
      const s = dev.station;
      const route = sd[s].dist[dev.node];
      if (!Number.isFinite(route)) {
        unreachable++;
        continue;
      }
      colRoute[i] = route;
      const local = stationEdges[s];
      walk(sd[s], dev.node, (u, v) => {
        edge(u, v).lv += 1;
        const key = u < v ? u * nNodes + v : v * nNodes + u;
        local.set(key, (local.get(key) || 0) + 1);
      });
    }
  }
  if (unreachable) warnings.push({ level: 'error', text: `도로망으로 수배전반에 닿지 못하는 기기가 ${unreachable}대 있습니다. 부지 형상을 확인하세요.` });

  // 2) 회로마다 가장 붐비는 구간의 회선 수로 저감계수를 정하고 굵기를 고른다.
  for (let i = 0; i < nDev; i++) {
    const dev = devices[i];
    const s = dev.station;
    let oneWay;
    let crowd = 1; // 이 회로가 지나는 구간 중 가장 많은 동반 회선 수
    if (atStation) {
      oneWay = p.station.lvAtStation;
      crowd = stations[s].devs.length;
    } else {
      if (!Number.isFinite(colRoute[i])) continue;
      oneWay = colRoute[i] * cab.slack + COL.spec.endAllow;
      walk(sd[s], dev.node, (u, v) => {
        const c = edge(u, v).lv;
        if (c > crowd) crowd = c;
      });
    }
    if (oneWay <= 0) continue;
    let gf = 1;
    let inBank = 1;
    if (grp.auto) {
      inBank = trenchBanks(crowd, grp.lvPerTrench).perBank;
      gf = groupFactor(colCat, inBank, grp.spacing, COL.spec.install);
    }
    const spec = gf === 1 ? COL.spec : { ...COL.spec, derate: COL.spec.derate * gf };
    const c = colCircuit(dev.strings, oneWay);
    pending.col.push({ c, spec, e: sizeCircuit(c, COL.fam, spec, COL.ctx), oneWay, extra: 0, count: 1, gf, inBank, dev });
    dev.colLen = oneWay;
    dev.colI = c.Idesign;
    dev.colGroup = inBank;
    dev.colGf = gf;
    stations[s].colLen += oneWay;
  }
  standardize(pending.col, COL, cab.tempC);
  for (const q of pending.col) {
    book(colCat, COL.fam, q.e, q.oneWay, 0, 1, q.gf, q.inBank);
    q.dev.vdCol = q.e.vdPct;
    q.dev.colSize = q.e.s;
    q.dev.colN = q.e.n;
  }

  // ── 내부망(22.9kV) 집전 피더 ─────────────────────────────────────
  const Vmv = p.mv.voltageKv * 1000;
  const mvText = mvName(p.mv.voltageKv);
  const closed = p.mv.topology === 'loop';
  const kvaToA = (kva) => (kva * 1000) / (Math.sqrt(3) * Vmv);
  const d0 = stations.map((S) => subD.dist[S.node]);
  const dss = stations.map((_, i) => stations.map((T2) => sd[i].dist[T2.node]));
  const routes = designFeeders({ d0, d: dss, load: stations.map((S) => S.kva / 1000), cap: p.mv.feederMaxMva, topology: p.mv.topology });

  // 단락 전류를 견디는 최소 굵기
  const scMin = shortCircuitMinSize(MV.fam.material, p.mv.faultKa, p.mv.faultSec);
  const mvMinSize = Math.max(MV.spec.minSize, scMin);
  if (scMin > 0 && !MV.fam.sizes.some((z) => (!MV.spec.stdOnly || z.std) && z.s >= scMin - 1e-9)) {
    warnings.push({ level: 'error', text: `단락 전류 ${p.mv.faultKa} kA·${p.mv.faultSec} s 를 견디려면 ${Math.ceil(scMin)}㎟ 이상이 필요한데, 고른 ${mvText} 케이블 계열에 그런 굵기가 없습니다.` });
  }

  // 1) 피더별 구간과 경로를 정하고 간선별 내부망 회선 수를 센다.
  const plan = routes.map((r, fi) => {
    const total = r.reduce((sum, i) => sum + stations[i].kva, 0);
    const nSeg = closed ? r.length + 1 : r.length;
    // 루프는 평상시 부하가 양쪽으로 반씩 나뉘는 지점에서 열어 둔다.
    let openAt = -1;
    if (closed) {
      let acc = 0;
      let best = Infinity;
      for (let m = 0; m <= r.length; m++) {
        const diff = Math.abs(2 * acc - total);
        if (diff < best) {
          best = diff;
          openAt = m;
        }
        if (m < r.length) acc += stations[r[m]].kva;
      }
    }
    const sumKva = (a, b) => {
      let v = 0;
      for (let j = a; j < b; j++) v += stations[r[j]].kva;
      return v;
    };
    const segs = [];
    for (let k = 0; k < nSeg; k++) {
      const from = k === 0 ? -1 : r[k - 1];
      const to = k < r.length ? r[k] : -1;
      let kvaDesign;
      let kvaOp;
      if (!closed) {
        kvaDesign = sumKva(k, r.length);
        kvaOp = kvaDesign;
      } else {
        kvaDesign = total;
        kvaOp = k < openAt ? sumKva(k, openAt) : k === openAt ? 0 : sumKva(openAt, k);
      }
      let route;
      let pathNodes;
      if (from < 0) {
        route = subD.dist[stations[to].node];
        pathNodes = net.pathTo(subD.prev, stations[to].node);
      } else if (to < 0) {
        route = subD.dist[stations[from].node];
        pathNodes = net.pathTo(subD.prev, stations[from].node);
      } else {
        route = sd[from].dist[stations[to].node];
        pathNodes = net.pathTo(sd[from].prev, stations[to].node);
      }
      for (let q = 1; q < pathNodes.length; q++) edge(pathNodes[q - 1], pathNodes[q]).mv += 1;
      segs.push({ feeder: fi, k, from, to, kvaDesign, kvaOp, route, oneWay: route * cab.slack + MV.spec.endAllow, pathNodes });
    }
    return { r, fi, total, nSeg, openAt, segs };
  });

  // 2) 구간별 굵기. 한 줄로 이어진 피더는 끝까지의 전압강하 합으로 한도를 지킨다.
  //    루프(어느 쪽이 끊겨도 버텨야 한다)와 한 굵기로 통일하는 피더는 허용 전압강하를 (전류 × 길이) 비율로 구간에 나눠 준다.
  const feeders = [];
  const mvSegs = [];
  let mvVdMax = 0;
  let mvVdFail = 0;
  for (const F of plan) {
    const { segs } = F;
    const basisA = (g) => kvaToA(closed ? g.kvaDesign : g.kvaOp);
    const moment = segs.reduce((sum, g) => sum + basisA(g) * g.oneWay, 0) || 1;
    const chain = !closed && MV.spec.taper && MV.spec.mode !== 'fixed' && segs.length > 1;
    let picks = segs.map((g) => {
      let crowd = 1;
      for (let q = 1; q < g.pathNodes.length; q++) {
        const c = edge(g.pathNodes[q - 1], g.pathNodes[q]).mv;
        if (c > crowd) crowd = c;
      }
      g.inBank = grp.auto ? trenchBanks(crowd, grp.mvPerTrench).perBank : 1;
      g.gf = grp.auto ? groupFactor('mv', g.inBank, grp.spacing, MV.spec.install) : 1;
      const share = (basisA(g) * g.oneWay) / moment;
      g.spec = { ...MV.spec, minSize: mvMinSize, derate: MV.spec.derate * g.gf, vdLimit: Math.max(1e-9, MV.spec.vdLimit * share) };
      g.c = { I: basisA(g), Idesign: kvaToA(g.kvaDesign) * (MV.spec.margin || 1), L: g.oneWay, V: Vmv, kind: 'ac3', pf: p.mv.pf };
      return chain ? null : sizeCircuit(g.c, MV.fam, g.spec, MV.ctx);
    });
    if (chain) {
      picks = sizeChain(segs, MV.fam, MV.ctx, MV.spec.vdLimit);
      segs.forEach((g, k) => (g.spec.vdLimit = picks[k].vdPct)); // 뒤에서 굵기 종류를 줄일 때도 이 구간의 전압강하가 지금보다 커지지 않게 한다
    } else if (!MV.spec.taper && picks.length) {
      const top = picks.reduce((a, b) => (b.s * b.n > a.s * a.n ? b : a));
      picks = picks.map(() => top);
    }
    segs.forEach((g, k) => pending.mv.push({ c: g.c, spec: g.spec, e: picks[k], oneWay: g.oneWay, extra: 0, count: 1, gf: g.gf, inBank: g.inBank, seg: g }));
  }
  standardize(pending.mv, MV, cab.tempC);
  for (const q of pending.mv) q.seg.pick = q.e;

  for (const F of plan) {
    const { r, fi, total, nSeg, openAt, segs } = F;
    segs.forEach((g) => {
      const e = g.pick;
      const sz = MV.fam.sizes.find((z) => z.s === e.s);
      const perf = circuitPerformance({ I: kvaToA(g.kvaOp), L: g.oneWay, V: Vmv, kind: 'ac3', pf: p.mv.pf }, MV.fam, sz, e.n, cab.tempC);
      const Idesign = kvaToA(g.kvaDesign) * (MV.spec.margin || 1);
      // 굵기를 통일했을 수 있으므로 이 구간의 저감계수로 허용전류를 다시 본다.
      const amp = ampacityOf(sz, MV.spec.install) * MV.spec.derate * g.gf * e.n * parallelFactor(e.n);
      g.size = e.s;
      g.parallel = e.n;
      g.I = kvaToA(g.kvaOp);
      g.Idesign = Idesign;
      g.vdPct = perf.vdPct;
      g.lossW = perf.lossW;
      g.okAmp = amp >= Idesign - 1e-9;
      g.okSc = !(scMin > 0) || e.s >= scMin - 1e-9;
      book('mv', MV.fam, { ...e, vdPct: perf.vdPct, lossW: perf.lossW, okAmp: g.okAmp && g.okSc, okVd: true }, g.oneWay, 0, 1, g.gf, g.inBank);
      const pts = [];
      for (const nd of g.pathNodes) pts.push(net.nx[nd], net.ny[nd]);
      g.pts = pts;
      delete g.pathNodes;
      delete g.pick;
      delete g.spec;
      delete g.c;
      mvSegs.push(g);
    });
    // 수배전반별 누적 전압강하
    if (!closed) {
      let acc = 0;
      for (const g of segs) {
        acc += g.vdPct;
        stations[g.to].vdMv = acc;
      }
    } else {
      let acc = 0;
      for (let k = 0; k < openAt; k++) {
        acc += segs[k].vdPct;
        stations[r[k]].vdMv = acc;
      }
      acc = 0;
      for (let k = nSeg - 1; k > openAt; k--) {
        acc += segs[k].vdPct;
        stations[r[k - 1]].vdMv = acc;
      }
    }
    let far = 0;
    r.forEach((si, order) => {
      stations[si].feeder = fi;
      stations[si].order = order;
      if (stations[si].vdMv > far) far = stations[si].vdMv;
    });
    if (far > mvVdMax) mvVdMax = far;
    if (far > MV.spec.vdLimit + 1e-9) mvVdFail++;
    feeders.push({ id: fi, stations: r.slice(), kva: total, len: segs.reduce((sum, g) => sum + g.route, 0), vdPct: far, openAt });
  }
  stat.mv.vdMax = mvVdMax;
  stat.mv.failVd = mvVdFail;

  // ── 트렌치 물량 ─────────────────────────────────────────────────
  // 한 열에 넣을 수 있는 회선 수를 넘으면 옆에 트렌치를 한 열 더 판다고 본다.
  const trench = emptyTrench();
  const edges = [];
  for (const e of use.values()) {
    const lvB = e.lv > 0 ? (grp.auto ? trenchBanks(e.lv, grp.lvPerTrench).banks : 1) : 0;
    const mvB = e.mv > 0 ? (grp.auto ? trenchBanks(e.mv, grp.mvPerTrench).banks : 1) : 0;
    const dcB = e.dc > 0 ? (grp.auto ? trenchBanks(e.dc, grp.dcPerTrench).banks : 1) : 0;
    const partial = Math.min(e.len, e.pa + e.pb);
    const lines = Math.max(lvB, mvB, dcB);
    trench.lv += e.len * lvB;
    trench.mv += e.len * mvB;
    trench.dc += dcB > 0 ? e.len * dcB : partial;
    if (lvB > 0) trench.lvRoute += e.len;
    if (mvB > 0) trench.mvRoute += e.len;
    if (lvB > 0 && mvB > 0) trench.shared += e.len;
    trench.route += lines > 0 ? e.len : partial;
    trench.total += lines > 0 ? e.len * lines : partial;
    if (e.dc > trench.maxDc) trench.maxDc = e.dc;
    if (e.lv > trench.maxLv) trench.maxLv = e.lv;
    if (e.mv > trench.maxMv) trench.maxMv = e.mv;
    if (lines > trench.maxLines) trench.maxLines = lines;
    if (lines > 0) edges.push({ x1: net.nx[e.a], y1: net.ny[e.a], x2: net.nx[e.b], y2: net.ny[e.b], dc: e.dc, lv: e.lv, mv: e.mv, lines });
  }
  const lvByStation = stationEdges.map((m) => {
    const out = [];
    for (const [key, count] of m) {
      const a = Math.floor(key / nNodes);
      const b = key - a * nNodes;
      out.push(net.nx[a], net.ny[a], net.nx[b], net.ny[b], count);
    }
    return out;
  });

  // ── 경고 ────────────────────────────────────────────────────────
  if (layout.parcel && layout.parcel.cap < layout.parcel.need) {
    const sp = layout.parcel;
    warnings.push({ level: 'warn', text: `필지 하나에 구조물 ${sp.need}개가 필요한데 가로 ${sp.cols}개 × 세로 ${sp.rows}행 = ${sp.cap}개만 놓을 수 있습니다. 필지 가로·세로를 늘리세요.` });
  }
  if (layout.parcels && layout.parcels.length < layout.parcel.N) {
    warnings.push({ level: 'warn', text: `필지 ${layout.parcel.N}개 가운데 ${layout.parcels.length}개만 놓았습니다. 빠진 필지를 줄이세요.` });
  }
  if (drawn) {
    // 도면대로 놓았으므로 용량은 도면의 모듈 수에서 나온다. 설계 용량이나 스트링당 모듈 수와 어긋나면 알린다
    const mwp = (drawn.modules * p.module.watt) / 1e6;
    if (Math.abs(mwp - p.layout.dcMWp) > 0.01 * p.layout.dcMWp) {
      warnings.push({ level: 'warn', text: `도면에 그려진 모듈은 ${drawn.modules.toLocaleString()}장(${mwp.toFixed(2)} MWp)으로 설계 용량 ${p.layout.dcMWp.toFixed(2)} MWp 와 다릅니다. 계산은 도면대로 했습니다.` });
    }
    if (drawn.spare > 0.01 * drawn.modules) {
      const each = drawn.zones > 1 ? `떨어진 구역 ${drawn.zones}곳의 끝마다 모듈이 남아 모두` : '모듈';
      warnings.push({ level: 'warn', text: `스트링당 ${p.table.modulesPerString}장으로 끊으면 ${each} ${drawn.spare.toLocaleString()}장(도면의 ${((drawn.spare / drawn.modules) * 100).toFixed(1)}%)이 빠집니다. 스트링당 모듈 수가 도면과 맞는지 확인하세요.` });
    }
    // 인버터 대수가 정해져 있으면 떨어진 구역마다 고르게 나뉘지 않아 한 대에 몰릴 수 있다
    if (p.inverter.type !== 'central' && p.inverter.count > 0 && drawn.zones > 1) {
      const fair = stringsPerDevice(p, dims);
      const most = devices.reduce((m, d) => Math.max(m, d.strings), 0);
      if (most > 1.25 * fair) {
        const need = layout.zones.reduce((m, z) => m + Math.ceil(z.strings / fair), 0);
        warnings.push({ level: 'warn', text: `떨어진 구역 ${drawn.zones}곳에 인버터 ${devices.length}대를 나누니 한 대에 최대 ${Math.round(most * dims.stringKwp).toLocaleString()} kWp(정격의 ${((most * dims.stringKwp) / p.inverter.ratedKw).toFixed(2)}배)가 걸립니다. 구역마다 정격에 맞추려면 ${need}대가 필요합니다. 인버터 대수를 확인하세요.` });
      }
    }
  }
  if (p.site.mode === 'polygon' && layout.fitTables < layout.targetTables) {
    const fit = (layout.fitTables * dims.tableKwp) / 1000;
    warnings.push({ level: 'warn', text: `부지에 ${fit.toFixed(1)} MWp 만 들어갑니다(목표 ${p.layout.dcMWp} MWp). 부지를 키우거나 행 간격을 줄이세요.` });
  }
  if (p.station.count > nDev) {
    warnings.push({ level: 'warn', text: `수배전반 수(${p.station.count})가 현장 기기 수(${nDev})보다 많아 ${N}대로 계산했습니다.` });
  }
  for (const cat of CATEGORY_ORDER) {
    const sc = stat[cat];
    const name = cat === 'mv' ? mvText : CABLE_CATEGORIES[cat].label;
    if (sc.failAmp) {
      const why = cat === 'mv' && scMin > 0 ? '허용전류 또는 단락 강도' : '허용전류';
      warnings.push({ level: 'error', text: `${name} ${sc.failAmp.toLocaleString()}회로가 ${why}를 만족하지 못합니다. 병렬 수 한도를 늘리거나 더 굵은 계열을 고르세요.` });
    }
    if (sc.failVd) {
      const what = cat === 'mv' ? '피더' : '회로';
      warnings.push({ level: 'warn', text: `${name} ${sc.failVd.toLocaleString()}${what}가 전압강하 한도 ${cab[cat].vdLimit}% 를 넘습니다.` });
    }
  }
  if (!isCentral) {
    const worst = stations.reduce((m, S) => Math.max(m, (S.kva * 1000) / (Math.sqrt(3) * p.inverter.acVoltage)), 0);
    if (worst > BUS_MAX_A) {
      warnings.push({ level: 'warn', text: `수배전반 1대의 저압 모선 전류가 최대 ${Math.round(worst).toLocaleString()} A 입니다. 저압 차단기(ACB ${BUS_MAX_A.toLocaleString()} A) 한도를 넘으므로 변압기·저압반을 나눠야 합니다.` });
    }
  }
  if (grp.auto && trench.maxLines >= 4) {
    const byCol = trench.maxLv / grp.lvPerTrench >= trench.maxDc / grp.dcPerTrench;
    const what = byCol ? `${CABLE_CATEGORIES[colCat].label} ${trench.maxLv}회선이` : `DC 스트링 ${trench.maxDc.toLocaleString()}회로가`;
    warnings.push({ level: 'warn', text: `한 구간에 ${what} 몰려 트렌치가 ${trench.maxLines}열 필요합니다. 수배전반을 더 나누거나 기기 배치를 바꾸면 줄어듭니다.` });
  }
  const over = feeders.filter((f) => f.kva / 1000 > p.mv.feederMaxMva + 1e-6).length;
  if (over) warnings.push({ level: 'warn', text: `수배전반 1대 용량이 피더 한도 ${p.mv.feederMaxMva} MVA 를 넘는 피더가 ${over}개 있습니다.` });

  return finish({ devices, stations, feeders, mvSegs, boq: Array.from(boq.values()), trench, edges, lvByStation, dcPolys, dcRows, dcPartials, sub, grouping, scMin, unit, knee, roads });

  function finish(o) {
    const boqRows = o.boq;
    const ins = p.econ.install;
    const perM = { dcString: ins.dcPerM, dcMain: ins.lvPerM, lv: ins.lvPerM, mv: ins.mvPerM };
    const perTerm = { dcString: ins.dcTerm, dcMain: ins.lvTerm, lv: ins.lvTerm, mv: ins.mvTerm };
    let installAll = 0;
    // 단가 가정을 바꿔 다시 계산할 때 쓰는 계수: 케이블비 = aCu × 동 단가 + aAl × 알루미늄 단가 + c0
    const model = { aCu: 0, aAl: 0, c0: 0 };
    for (const r of boqRows) {
      const fam = familyOf(r.family, r.cat);
      const kg = metalKgPerM(fam, r.size);
      r.cost = r.cableLen * r.unitPrice;
      r.cuKg = r.cableLen * kg.cu;
      r.alKg = r.cableLen * kg.al;
      // 포설비(가닥·m 당) + 단말 처리비(도체 끝 1개소 당, 회로마다 양 끝)
      r.install = r.cableLen * perM[r.cat] + r.circuits * CABLE_CATEGORIES[r.cat].conductors * r.parallel * 2 * perTerm[r.cat];
      installAll += r.install;
      const priceKey = `${fam.id}|${r.size}`;
      const booked = priceBookEntry(cab.priceBook, priceKey);
      if (hasPriceOverride(cab.priceOverrides, priceKey)) model.c0 += r.cost;
      else if (booked) {
        // 견적기 단가표: 금속 값에 비례하는 부분만 금속 단가를 따라 움직인다
        model.aCu += r.cableLen * booked.kCu;
        model.aAl += r.cableLen * booked.kAl;
        model.c0 += r.cableLen * booked.fixed;
      } else {
        model.aCu += r.cuKg * (1 + fam.price.m);
        model.aAl += r.alKg * (1 + fam.price.m);
        model.c0 += r.cableLen * (fam.price.a + fam.price.b * r.size);
      }
      const sc = stat[r.cat];
      sc.cost += r.cost;
      sc.cuKg += r.cuKg;
      sc.alKg += r.alKg;
    }
    boqRows.sort((a, b) => CATEGORY_ORDER.indexOf(a.cat) - CATEGORY_ORDER.indexOf(b.cat) || a.size - b.size || a.parallel - b.parallel);

    // 필지로 나눈 배치는 필지의 마지막 구조물에 스트링이 덜 얹힐 수 있어 스트링 수에서 용량을 잡는다
    const nStrings = layout.strings != null ? layout.strings : tables.length * p.table.stringsPerTable;
    const dcKwp = layout.strings != null ? nStrings * dims.stringKwp : tables.length * dims.tableKwp;
    const acKw = o.devices.reduce((s, d) => s + d.kwAc, 0);
    const totals = {
      dcKwp,
      acKw,
      dcAcRatio: acKw > 0 ? dcKwp / acKw : 0,
      nTables: tables.length,
      nStrings,
      nDevices: o.devices.length,
      nStations: o.stations.length,
      nFeeders: o.feeders.length,
      stationKva: o.stations.length ? o.stations.reduce((s, S) => s + S.kva, 0) / o.stations.length : 0,
      stationKvaMax: o.stations.reduce((m, S) => Math.max(m, S.kva), 0),
      fitKwp: layout.fitTables * dims.tableKwp, // 부지에 들어갈 수 있는 최대 용량
      targetKwp: p.layout.dcMWp * 1000,
      areaHa: layout.area / 1e4,
      mwpPerHa: layout.area > 0 ? dcKwp / 1000 / (layout.area / 1e4) : 0,
      cableLen: 0,
      cableCost: 0,
      cuKg: 0,
      alKg: 0,
      lossW: 0,
      vdWorst: 0,
      onRoadDevices: o.devices.filter((d) => d.li >= 0).length, // 도로변에 놓인 기기 수
    };
    for (const c of CATEGORY_ORDER) {
      totals.cableLen += stat[c].cableLen;
      totals.cableCost += stat[c].cost;
      totals.cuKg += stat[c].cuKg;
      totals.alKg += stat[c].alKg;
      totals.lossW += stat[c].lossW;
      stat[c].vdAvg = stat[c].circuits ? stat[c].vdSum / stat[c].circuits : 0;
      stat[c].gfAvg = stat[c].circuits ? stat[c].gfSum / stat[c].circuits : 1;
    }
    for (const d of o.devices) {
      const v = d.vdDc + d.vdCol + (o.stations[d.station] ? o.stations[d.station].vdMv : 0);
      d.vdTotal = v;
      if (v > totals.vdWorst) totals.vdWorst = v;
    }
    totals.lossPct = acKw > 0 ? (totals.lossW / 1000 / acKw) * 100 : 0;
    totals.lossMWhYr = (totals.lossW / 1e6) * p.econ.lossHours;
    const lossNpv = totals.lossW * lossValuePerW(p.econ);
    const trenchAll = o.trench.total * p.econ.trenchCost;
    const stationAll = o.stations.reduce((s, S) => s + p.econ.stationFixed * 1e6 + S.kva * p.econ.transformerPerKva, 0);
    const cost = {
      cable: totals.cableCost,
      install: ins.include ? installAll : 0,
      trench: p.econ.includeTrench ? trenchAll : 0,
      station: p.econ.includeStation ? stationAll : 0,
      loss: p.econ.includeLoss ? lossNpv : 0,
      // 포함 여부와 상관없이 계산해 둔 값(참고 표시용)
      lossNpv,
      trenchAll,
      stationAll,
      installAll,
    };
    cost.capex = cost.cable + cost.install + cost.trench + cost.station;
    cost.total = cost.capex + cost.loss;
    // 설계(물량)는 그대로 두고 단가만 바꿔 비용을 다시 구할 때 쓰는 값
    cost.model = {
      ...model,
      installAll,
      trenchM: o.trench.total,
      nStations: o.stations.length,
      kvaSum: o.stations.reduce((s, S) => s + S.kva, 0),
      lossW: totals.lossW,
    };

    const tableDev = o.grouping ? o.grouping.tableGroup : new Int32Array(0);
    return {
      params: p,
      site: {
        poly: layout.poly,
        holes: layout.holes,
        bbox: layout.bbox,
        area: layout.area,
        roadsV: layout.roadsV,
        roadsH: layout.roadsH,
        // 도면에서 읽은 배치: 둘째 구역부터의 둘레 선 · 도로 선분 · 구역끼리 잇는 선 · 도면 요약. 아니면 비어 있다
        more: layout.more || [],
        roadSegs: layout.roadSegs || null,
        links: layout.links || [],
        drawing: drawn,
        roadGrid: o.roads ? o.roads.grid : 0,
        aisle: o.roads ? o.roads.aisle || 0 : 0,
        perim: o.roads ? o.roads.perim : 0,
        // 필지로 나눈 배치: 필지 사각형(어느 수배전반의 것인지 포함) · 빠진 필지 · 격자의 남는 자리 · 필지 크기 ·
        // 필지 사이 틈(둑·농로·배수로)의 위치와 폭 · 종류별 길이 합 · 울타리 길이. 아니면 parcels 가 null
        parcels: layout.parcels ? parcelsWithStation(layout.parcels, o.devices) : null,
        skipped: layout.skipped || [],
        empties: layout.empties || [],
        parcel: layout.parcel || null,
        grid: layout.parcels ? { cols: layout.nBands, rows: layout.nBlocks } : null,
        stripsV: layout.stripsV || null,
        stripsH: layout.stripsH || null,
        stripLen: layout.stripLen || null,
        fence: layout.fence || 0,
      },
      dims,
      tables,
      tableDev,
      stringsPerDevice: o.grouping ? o.grouping.K : 0,
      devices: o.devices,
      stations: o.stations,
      substation: o.sub ? { x: o.sub.x, y: o.sub.y } : null,
      feeders: o.feeders,
      mvSegs: o.mvSegs,
      edges: o.edges || [],
      lvByStation: o.lvByStation || [],
      dcPolys: o.dcPolys || [],
      dcRows: o.dcRows || [],
      dcPartials: o.dcPartials || [],
      collector: isCentral ? 'dcMain' : 'lv',
      mvKv: p.mv.voltageKv,
      mvName: mvName(p.mv.voltageKv),
      atStation,
      scMin: o.scMin || 0,
      unit: o.unit || null,
      knee: o.knee || 0,
      stat,
      boq: boqRows,
      trench: o.trench,
      totals,
      cost,
      warnings,
      ms: Date.now() - t0,
    };
  }
}

/** 필지마다 그 필지의 발전소(수배전반) 번호를 붙인다 */
function parcelsWithStation(parcels, devices) {
  const st = new Map();
  for (const d of devices) if (d.cell !== undefined && !st.has(d.cell)) st.set(d.cell, d.station);
  return parcels.map((c) => ({ id: c.id, k: c.k, j: c.j, x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, tables: c.tables, station: st.has(c.id) ? st.get(c.id) : -1 }));
}

/** 비교표·스윕·최적화에 쓰는 한 줄 요약 */
export function summarize(r) {
  const km = (m) => m / 1000;
  const s = r.stat;
  const col = s[r.collector] || s.lv;
  return {
    name: r.params.name,
    mvKv: r.params.mv.voltageKv,
    dcMWp: r.totals.dcKwp / 1000,
    acMW: r.totals.acKw / 1000,
    nDevices: r.totals.nDevices,
    nStations: r.totals.nStations,
    stationMva: r.totals.stationKva / 1000,
    stationMvaMax: r.totals.stationKvaMax / 1000,
    nFeeders: r.totals.nFeeders,
    onRoadDevices: r.totals.onRoadDevices,
    kmDcString: km(s.dcString.cableLen),
    kmDcMain: km(s.dcMain.cableLen),
    kmLv: km(s.lv.cableLen),
    kmMv: km(s.mv.cableLen),
    kmCollector: km(s.lv.cableLen + s.dcMain.cableLen),
    kmTotal: km(r.totals.cableLen),
    kmCircuitLv: km(s.lv.circuitLen + s.dcMain.circuitLen),
    kmCircuitMv: km(s.mv.circuitLen),
    cuTon: r.totals.cuKg / 1000,
    alTon: r.totals.alKg / 1000,
    kmTrench: km(r.trench.total),
    kmTrenchRoute: km(r.trench.route),
    kmTrenchLv: km(r.trench.lv),
    kmTrenchMv: km(r.trench.mv),
    trenchLines: r.trench.maxLines,
    groupFactor: col.gfMin,
    costDcString: s.dcString.cost,
    costDcMain: s.dcMain.cost,
    costLv: s.lv.cost,
    costMv: s.mv.cost,
    costCollector: s.lv.cost + s.dcMain.cost,
    costCable: r.cost.cable,
    costInstall: r.cost.install,
    costTrench: r.cost.trench,
    costStation: r.cost.station,
    costModel: r.cost.model,
    costLoss: r.cost.lossNpv, // 손실 현재가치(총비용 포함 여부와 무관)
    costLossInc: r.cost.loss, // 총비용에 들어간 손실분
    costCapex: r.cost.capex,
    costTotal: r.cost.total,
    lossKw: r.totals.lossW / 1000,
    lossPct: r.totals.lossPct,
    lossMWhYr: r.totals.lossMWhYr,
    vdDc: s.dcString.vdMax,
    vdCollector: Math.max(s.lv.vdMax, s.dcMain.vdMax),
    vdMv: s.mv.vdMax,
    vdWorst: r.totals.vdWorst,
    warnings: r.warnings.length,
    errors: r.warnings.filter((w) => w.level === 'error').length,
  };
}
