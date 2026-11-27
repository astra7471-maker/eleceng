// 시나리오 하나를 끝까지 계산한다.
// 배치 → 스트링 묶음 → 현장 기기 → 수배전반 → 케이블 경로·굵기 → 물량·손실·비용

import { buildLayout } from './layout.js';
import { buildGroups } from './grouping.js';
import { buildAnchors, placeStations } from './stations.js';
import { rowAccess, snapToRoad, substationTarget } from './devices.js';
import { designFeeders } from './mv.js';
import {
  CABLE_CATEGORIES,
  circuitPerformance,
  familyOf,
  installOf,
  lossValuePerW,
  metalKgPerM,
  sizeCircuit,
  unitPrice,
} from './cables.js';
import { normalizeParams } from './defaults.js';

export const CATEGORY_ORDER = ['dcString', 'dcMain', 'lv', 'mv'];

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
  return { circuits: 0, circuitLen: 0, cableLen: 0, lossW: 0, vdMax: 0, vdSum: 0, failAmp: 0, failVd: 0, cost: 0, cuKg: 0, alKg: 0 };
}

/**
 * @param input 시나리오 파라미터(일부만 줘도 됨)
 * @param cache 단계별 결과를 재사용할 객체. 같은 객체를 계속 넘기면 스윕이 빨라진다.
 */
export function evaluate(input, cache = null) {
  const t0 = Date.now();
  const p = normalizeParams(input);
  const warnings = [];
  const cab = p.cables;
  const isCentral = p.inverter.type === 'central';
  const atStation = !isCentral && p.inverter.placement === 'station';

  const kL = JSON.stringify([
    p.site.mode,
    p.site.aspect,
    p.site.mode === 'polygon' ? p.site.polygon : null,
    p.site.capToTarget,
    p.layout,
    p.module.watt,
    p.module.length,
    p.module.width,
    p.table,
  ]);
  const layout = memo(cache, 'layout', kL, 4, () => buildLayout(p));
  const dims = layout.dims;
  const tables = layout.tables;

  const stat = {};
  for (const c of CATEGORY_ORDER) stat[c] = emptyStat();

  if (tables.length === 0) {
    warnings.push({ level: 'error', text: '부지에 구조물이 하나도 들어가지 않습니다. 부지를 키우거나 이격 거리·행 간격을 줄이세요.' });
    return finish({ devices: [], stations: [], feeders: [], mvSegs: [], boq: [], trench: { dc: 0, lv: 0, mv: 0, total: 0, shared: 0, maxDc: 0, maxLv: 0, maxMv: 0 } });
  }
  if (dims.tableDepth > p.layout.rowPitch) {
    warnings.push({ level: 'warn', text: `행 간격 ${p.layout.rowPitch} m 가 구조물 투영 폭 ${dims.tableDepth.toFixed(1)} m 보다 좁아 행이 겹칩니다.` });
  }

  const kG = kL + JSON.stringify([p.inverter.type, isCentral ? p.inverter.combinerStrings : [p.inverter.ratedKw, p.inverter.dcAcRatio]]);
  const grouping = memo(cache, 'groups', kG, 4, () => buildGroups(p, layout));
  const kA = kG + (p.inverter.placement === 'center' ? '|c' : '|r');
  const anchors = memo(cache, 'anchors', kA, 4, () => buildAnchors(p, layout, grouping));
  const lossValue = lossValuePerW(p.econ);
  const specOf = (cat) => {
    const spec = { ...cab[cat] };
    const fam = familyOf(spec.family, cat);
    spec.install = installOf(fam, spec.install);
    return { spec, fam, ctx: { tempC: cab.tempC, lossValue, price: (s) => unitPrice(fam, s, p.econ, cab.priceOverrides) } };
  };
  const Vdc = dims.stringVmp;
  const Idc = p.module.imp;
  const Iac = (p.inverter.maxKva * 1000) / (Math.sqrt(3) * p.inverter.acVoltage);

  // 수배전반까지 가는 케이블(집중 배치면 DC 스트링, 아니면 집전 케이블)이 허용전류로 정한
  // 최소 굵기 그대로 갈 수 있는 한계 길이. 이보다 길면 전압강하 때문에 굵기가 길이에 비례해
  // 커지므로, 군집을 나눌 때 긴 회로에 벌점을 준다.
  const kneeCat = atStation ? 'dcString' : isCentral ? 'dcMain' : 'lv';
  const knee = (() => {
    const K = specOf(kneeCat);
    const nStr = grouping.K;
    const base =
      kneeCat === 'dcString'
        ? { I: Idc, Idesign: 1.25 * p.module.isc, V: Vdc, kind: 'dc' }
        : kneeCat === 'dcMain'
          ? { I: nStr * Idc, Idesign: 1.25 * nStr * p.module.isc, V: Vdc, kind: 'dc' }
          : { I: Iac, Idesign: Iac * (K.spec.margin || 1), V: p.inverter.acVoltage, kind: 'ac3', pf: 1 };
    const e = sizeCircuit({ ...base, L: 1 }, K.fam, K.spec, K.ctx);
    if (!(e.vdPct > 0)) return 300;
    const oneWay = K.spec.vdLimit / e.vdPct; // 1 m 당 전압강하(%)로 나눈 한계 편도 길이
    return Math.min(2000, Math.max(30, (oneWay - K.spec.endAllow) / cab.slack));
  })();

  const kS = `${kA}|${p.station.count}|${p.station.balanceTol}|${Math.round(knee / 10)}`;
  const st = memo(cache, 'stations', kS, 24, () => placeStations(p, anchors, Math.round(knee / 10) * 10));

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
    stations.push({
      id: s,
      node,
      x: net.nx[node],
      y: net.ny[node],
      manual,
      devs: [],
      strings: 0,
      kwp: 0,
      kwAc: 0,
      kva: 0,
      colLen: 0,
      vdMv: 0,
      feeder: -1,
      order: -1,
    });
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
      tables: a.tables,
      vdDc: 0,
      vdCol: 0,
      colLen: 0,
      colSize: 0,
      colN: 0,
    };
    S.devs.push(i);
    S.strings += a.strings;
    S.kwp += kwp;
    S.kwAc += kwAc;
    S.kva += kva;
  }

  const sd = stations.map((S) => net.dijkstra(S.node));
  const subD = net.dijkstra(sub.node);
  const nNodes = net.nodeCount;

  // 도로망 간선별 포설 회선 수 (트렌치 물량과 배선도 굵기 표시에 쓴다)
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
  const book = (cat, fam, e, oneWay, extra, count) => {
    const k = CABLE_CATEGORIES[cat].conductors;
    const cableLen = (k * e.n * oneWay + extra) * count;
    const sc = stat[cat];
    sc.circuits += count;
    sc.circuitLen += oneWay * count;
    sc.cableLen += cableLen;
    sc.lossW += e.lossW * count;
    sc.vdSum += e.vdPct * count;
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

  // ── DC 스트링 케이블 ─────────────────────────────────────────────
  const DC = specOf('dcString');
  const IdcDesign = 1.25 * p.module.isc;
  const ret = DC.spec.returnRun ? dims.stringSpan : 0;
  const dcPolys = []; // 어레이 안 L자 경로 [x1,y1,x2,y2,x3,y3]
  const dcRows = []; // 집중 배치: 행을 따라 도로까지 [x1,y1,x2,y2]
  const dcPartials = []; // 집중 배치: 도로 진입점 ~ 첫 노드 [x1,y1,x2,y2,count]
  const dcInject = stations.map(() => new Map());
  for (let i = 0; i < nDev; i++) {
    const dev = devices[i];
    const dj = sd[dev.station];
    let vdMax = 0;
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
      const e = sizeCircuit({ I: Idc, Idesign: IdcDesign, L: oneWay + ret / 2, V: Vdc, kind: 'dc' }, DC.fam, DC.spec, DC.ctx);
      book('dcString', DC.fam, e, oneWay, ret, m.n);
      if (e.vdPct > vdMax) vdMax = e.vdPct;
    }
    dev.vdDc = vdMax;
  }
  if (atStation) {
    for (let s = 0; s < N; s++) {
      for (const [node, f] of dcInject[s]) walk(sd[s], node, (u, v) => (edge(u, v).dc += f));
    }
  }

  // ── 집전 케이블: 인버터→변압기(저압 AC) 또는 접속반→인버터(DC 간선) ──
  const colCat = isCentral ? 'dcMain' : 'lv';
  const COL = specOf(colCat);
  const stationEdges = stations.map(() => new Map());
  let unreachable = 0;
  for (let i = 0; i < nDev; i++) {
    const dev = devices[i];
    const s = dev.station;
    let oneWay;
    if (atStation) {
      oneWay = p.station.lvAtStation;
    } else {
      const route = sd[s].dist[dev.node];
      if (!Number.isFinite(route)) {
        unreachable++;
        continue;
      }
      oneWay = route * cab.slack + COL.spec.endAllow;
      const local = stationEdges[s];
      walk(sd[s], dev.node, (u, v) => {
        edge(u, v).lv += 1;
        const key = u < v ? u * nNodes + v : v * nNodes + u;
        local.set(key, (local.get(key) || 0) + 1);
      });
    }
    if (oneWay <= 0) continue;
    const c = isCentral
      ? { I: dev.strings * Idc, Idesign: 1.25 * dev.strings * p.module.isc, L: oneWay, V: Vdc, kind: 'dc' }
      : { I: Iac, Idesign: Iac * (COL.spec.margin || 1), L: oneWay, V: p.inverter.acVoltage, kind: 'ac3', pf: 1 };
    const e = sizeCircuit(c, COL.fam, COL.spec, COL.ctx);
    book(colCat, COL.fam, e, oneWay, 0, 1);
    dev.vdCol = e.vdPct;
    dev.colLen = oneWay;
    dev.colSize = e.s;
    dev.colN = e.n;
    stations[s].colLen += oneWay;
  }
  if (unreachable) warnings.push({ level: 'error', text: `도로망으로 수배전반에 닿지 못하는 기기가 ${unreachable}대 있습니다. 부지 형상을 확인하세요.` });

  // ── 22.9kV 집전 피더 ────────────────────────────────────────────
  const MV = specOf('mv');
  const Vmv = p.mv.voltageKv * 1000;
  const closed = p.mv.topology === 'loop';
  const kvaToA = (kva) => (kva * 1000) / (Math.sqrt(3) * Vmv);
  const d0 = stations.map((S) => subD.dist[S.node]);
  const dss = stations.map((_, i) => stations.map((T2) => sd[i].dist[T2.node]));
  const routes = designFeeders({
    d0,
    d: dss,
    load: stations.map((S) => S.kva / 1000),
    cap: p.mv.feederMaxMva,
    topology: p.mv.topology,
  });
  const feeders = [];
  const mvSegs = [];
  let mvVdMax = 0;
  let mvVdFail = 0;
  routes.forEach((r, fi) => {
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
      segs.push({ feeder: fi, k, from, to, kvaDesign, kvaOp, route, oneWay: route * cab.slack + MV.spec.endAllow, pathNodes });
    }
    // 허용 전압강하를 (전류 × 길이) 비율로 구간에 나눠 주고 구간별로 굵기를 고른다.
    const basisA = (g) => kvaToA(closed ? g.kvaDesign : g.kvaOp);
    const moment = segs.reduce((sum, g) => sum + basisA(g) * g.oneWay, 0) || 1;
    let picks = segs.map((g) => {
      const share = (basisA(g) * g.oneWay) / moment;
      const spec = { ...MV.spec, vdLimit: Math.max(1e-9, MV.spec.vdLimit * share) };
      const c = { I: basisA(g), Idesign: kvaToA(g.kvaDesign) * (MV.spec.margin || 1), L: g.oneWay, V: Vmv, kind: 'ac3', pf: p.mv.pf };
      return sizeCircuit(c, MV.fam, spec, MV.ctx);
    });
    if (!MV.spec.taper && picks.length) {
      const top = picks.reduce((a, b) => (b.amp > a.amp ? b : a));
      picks = picks.map(() => top);
    }
    segs.forEach((g, k) => {
      const e = picks[k];
      const sz = MV.fam.sizes.find((z) => z.s === e.s);
      const perf = circuitPerformance({ I: kvaToA(g.kvaOp), L: g.oneWay, V: Vmv, kind: 'ac3', pf: p.mv.pf }, MV.fam, sz, e.n, cab.tempC);
      const Idesign = kvaToA(g.kvaDesign) * (MV.spec.margin || 1);
      g.size = e.s;
      g.parallel = e.n;
      g.I = kvaToA(g.kvaOp);
      g.Idesign = Idesign;
      g.vdPct = perf.vdPct;
      g.lossW = perf.lossW;
      g.okAmp = e.amp >= Idesign - 1e-9;
      book('mv', MV.fam, { ...e, vdPct: perf.vdPct, lossW: perf.lossW, okAmp: g.okAmp, okVd: true }, g.oneWay, 0, 1);
      const pts = [];
      for (let q = 0; q < g.pathNodes.length; q++) {
        const nd = g.pathNodes[q];
        pts.push(net.nx[nd], net.ny[nd]);
        if (q > 0) edge(g.pathNodes[q - 1], nd).mv += 1;
      }
      g.pts = pts;
      delete g.pathNodes;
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
  });
  stat.mv.vdMax = mvVdMax;
  stat.mv.failVd = mvVdFail;

  // ── 트렌치(포설 경로) 물량 ───────────────────────────────────────
  const trench = { dc: 0, lv: 0, mv: 0, total: 0, shared: 0, maxDc: 0, maxLv: 0, maxMv: 0 };
  const edges = [];
  for (const e of use.values()) {
    const partial = Math.min(e.len, e.pa + e.pb);
    const dcLen = e.dc > 0 ? e.len : partial;
    trench.dc += dcLen;
    if (e.lv > 0) trench.lv += e.len;
    if (e.mv > 0) trench.mv += e.len;
    if (e.lv > 0 && e.mv > 0) trench.shared += e.len;
    trench.total += e.lv > 0 || e.mv > 0 || e.dc > 0 ? e.len : partial;
    if (e.dc > trench.maxDc) trench.maxDc = e.dc;
    if (e.lv > trench.maxLv) trench.maxLv = e.lv;
    if (e.mv > trench.maxMv) trench.maxMv = e.mv;
    if (e.dc > 0 || e.lv > 0 || e.mv > 0) {
      edges.push({ x1: net.nx[e.a], y1: net.ny[e.a], x2: net.nx[e.b], y2: net.ny[e.b], dc: e.dc, lv: e.lv, mv: e.mv });
    }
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
  if (p.site.mode === 'polygon' && layout.fitTables < layout.targetTables) {
    const fit = (layout.fitTables * dims.tableKwp) / 1000;
    warnings.push({ level: 'warn', text: `부지에 ${fit.toFixed(1)} MWp 만 들어갑니다(목표 ${p.layout.dcMWp} MWp). 부지를 키우거나 행 간격을 줄이세요.` });
  }
  if (p.station.count > nDev) {
    warnings.push({ level: 'warn', text: `수배전반 수(${p.station.count})가 현장 기기 수(${nDev})보다 많아 ${N}대로 계산했습니다.` });
  }
  for (const cat of CATEGORY_ORDER) {
    const sc = stat[cat];
    const name = CABLE_CATEGORIES[cat].label;
    if (sc.failAmp) warnings.push({ level: 'error', text: `${name} ${sc.failAmp.toLocaleString()}회로가 허용전류를 만족하지 못합니다. 병렬 수 한도를 늘리거나 더 굵은 계열을 고르세요.` });
    if (sc.failVd) {
      const unit = cat === 'mv' ? '피더' : '회로';
      warnings.push({ level: 'warn', text: `${name} ${sc.failVd.toLocaleString()}${unit}가 전압강하 한도 ${cab[cat].vdLimit}% 를 넘습니다.` });
    }
  }
  if (!isCentral) {
    const worst = stations.reduce((m, S) => Math.max(m, (S.kva * 1000) / (Math.sqrt(3) * p.inverter.acVoltage)), 0);
    if (worst > 6300) {
      warnings.push({ level: 'warn', text: `수배전반 1대의 저압 모선 전류가 최대 ${Math.round(worst).toLocaleString()} A 입니다. 저압 차단기(ACB 6,300 A) 한도를 넘으므로 변압기·저압반을 나눠야 합니다.` });
    }
  }
  const over = feeders.filter((f) => f.kva / 1000 > p.mv.feederMaxMva + 1e-6).length;
  if (over) warnings.push({ level: 'warn', text: `수배전반 1대 용량이 피더 한도 ${p.mv.feederMaxMva} MVA 를 넘는 피더가 ${over}개 있습니다.` });

  return finish({ devices, stations, feeders, mvSegs, boq: Array.from(boq.values()), trench, edges, lvByStation, dcPolys, dcRows, dcPartials, sub, grouping, st });

  function finish(o) {
    const boqRows = o.boq;
    for (const r of boqRows) {
      const fam = familyOf(r.family, r.cat);
      const kg = metalKgPerM(fam, r.size);
      r.cost = r.cableLen * r.unitPrice;
      r.cuKg = r.cableLen * kg.cu;
      r.alKg = r.cableLen * kg.al;
      const sc = stat[r.cat];
      sc.cost += r.cost;
      sc.cuKg += r.cuKg;
      sc.alKg += r.alKg;
    }
    boqRows.sort((a, b) => CATEGORY_ORDER.indexOf(a.cat) - CATEGORY_ORDER.indexOf(b.cat) || a.size - b.size || a.parallel - b.parallel);

    const dcKwp = tables.length * dims.tableKwp;
    const acKw = o.devices.reduce((s, d) => s + d.kwAc, 0);
    const nStrings = tables.length * p.table.stringsPerTable;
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
    };
    for (const c of CATEGORY_ORDER) {
      totals.cableLen += stat[c].cableLen;
      totals.cableCost += stat[c].cost;
      totals.cuKg += stat[c].cuKg;
      totals.alKg += stat[c].alKg;
      totals.lossW += stat[c].lossW;
      stat[c].vdAvg = stat[c].circuits ? stat[c].vdSum / stat[c].circuits : 0;
    }
    for (const d of o.devices) {
      const v = d.vdDc + d.vdCol + (o.stations[d.station] ? o.stations[d.station].vdMv : 0);
      d.vdTotal = v;
      if (v > totals.vdWorst) totals.vdWorst = v;
    }
    totals.lossPct = acKw > 0 ? (totals.lossW / 1000 / acKw) * 100 : 0;
    totals.lossMWhYr = (totals.lossW / 1e6) * p.econ.lossHours;
    const cost = {
      cable: totals.cableCost,
      trench: p.econ.includeTrench ? o.trench.total * p.econ.trenchCost : 0,
      station: p.econ.includeStation
        ? o.stations.reduce((s, S) => s + p.econ.stationFixed * 1e6 + S.kva * p.econ.transformerPerKva, 0)
        : 0,
      loss: totals.lossW * lossValuePerW(p.econ),
    };
    cost.capex = cost.cable + cost.trench + cost.station;
    cost.total = cost.capex + cost.loss;

    const tableDev = o.grouping ? o.grouping.tableGroup : new Int32Array(0);
    return {
      params: p,
      site: { poly: layout.poly, bbox: layout.bbox, area: layout.area, roadsV: layout.roadsV, roadsH: layout.roadsH },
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
      atStation,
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

/** 비교표·스윕에 쓰는 한 줄 요약 */
export function summarize(r) {
  const km = (m) => m / 1000;
  const s = r.stat;
  return {
    name: r.params.name,
    dcMWp: r.totals.dcKwp / 1000,
    acMW: r.totals.acKw / 1000,
    nDevices: r.totals.nDevices,
    nStations: r.totals.nStations,
    stationMva: r.totals.stationKva / 1000,
    nFeeders: r.totals.nFeeders,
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
    kmTrenchLv: km(r.trench.lv),
    kmTrenchMv: km(r.trench.mv),
    costDcString: s.dcString.cost,
    costDcMain: s.dcMain.cost,
    costLv: s.lv.cost,
    costMv: s.mv.cost,
    costCollector: s.lv.cost + s.dcMain.cost,
    costCable: r.cost.cable,
    costTrench: r.cost.trench,
    costStation: r.cost.station,
    costLoss: r.cost.loss,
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
