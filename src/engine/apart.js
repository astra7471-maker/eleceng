// 서로 떨어진 구역이 여럿인 도면 배치에서 수배전반을 나누고, 몇 대가 알맞은지 찾는다.
//
// 이어진 한 덩어리 땅에서는 수배전반마다 기기 수를 고르게 맞춘다(stations.js). 구역이 수백 m 씩 떨어져 있으면 그 규칙이
// 한 구역의 기기를 먼 구역의 수배전반에 물려 저압 케이블을 크게 늘린다. 그래서 여기서는 크기를 맞추지 않고,
// 저압 모선이 감당하는 용량 안에서 가까운 수배전반에 물린다(작은 구역은 작은 수배전반이 된다).

/** 저압 차단기(ACB)의 가장 큰 정격 (A). 수배전반 한 대의 저압 모선이 넘지 않게 하는 값 */
export const BUS_MAX_A = 6300;

/** 수배전반을 구역에 맞춰 나누는 배치인가. 단위 발전소로 나눈 단지는 발전소마다 크기가 같아야 하므로 구역이 떨어져 있어도 아니다 */
export function isApart(p, drawing) {
  return !!drawing && drawing.zones > 1 && !(p.station.plants > 0);
}

/** 수배전반 한 대에 물릴 수 있는 기기 수: 저압 모선(스트링 인버터)과 피더 한 회선의 한도로 정한다 */
function deviceLimit(p, devices) {
  let kva = p.mv.feederMaxMva * 1000;
  let each = p.inverter.maxKva;
  if (p.inverter.type === 'central') {
    const strings = devices.reduce((s, d) => s + d.strings, 0);
    each = (strings * p.table.modulesPerString * p.module.watt) / 1000 / (p.inverter.dcAcRatio || 1) / devices.length;
  } else kva = Math.min(kva, (BUS_MAX_A * Math.sqrt(3) * p.inverter.acVoltage) / 1000);
  return Math.max(1, Math.floor(kva / Math.max(1, each) + 1e-9));
}

/**
 * 수배전반을 한 대씩 늘려 가며 자리를 정한다: 지금 자리들에 하나를 더 놓을 때 거리 비용이 가장 많이 줄어드는 자리를 고르고,
 * 배정과 자리를 다시 다듬는다(optimize). 이어서 여러 수배전반에 갈려 물린 작은 구역을 한쪽으로 모아 본다(gather).
 * 앞의 대수에서 구한 것은 anchors 에 남겨 두었다가 다음 대수를 구할 때 이어서 쓴다.
 * @param anchors buildAnchors 의 결과. apart[d] 는 기기 d 가 있는 구역의 번호
 * @param knee 이 길이를 넘는 회로에 벌점을 주는 기준(m)
 * @param tool stations.js 의 { optimize, renumber }
 */
export function placeApart(p, anchors, knee, { optimize, renumber }) {
  const { devices, D } = anchors;
  const n = devices.length;
  const N = Math.max(1, Math.min(n, p.station.count));
  const nC = D[0].length;
  const bus = deviceLimit(p, devices);
  // 물릴 수 있는 기기 수의 범위. 대수가 모자라 평균이 한도를 넘으면 고르게 나눈다
  const limits = (k) => ({ cap: Math.max(Math.ceil(n / k), bus), minSize: 1 });
  const cost = (d, c) => {
    const v = D[d][c];
    if (!(v < 1e12)) return 1e12;
    return devices[d].strings * (v <= knee ? v : (v * v) / knee);
  };

  if (!anchors.chains) anchors.chains = new Map();
  const key = `${knee}|${bus}`;
  if (!anchors.chains.has(key)) anchors.chains.set(key, [null, optimize(anchors, 1, new Int32Array(n), knee, { cap: n, minSize: 1 })]);
  const chain = anchors.chains.get(key); // chain[k] = k 대일 때
  while (chain.length <= N) {
    const k = chain.length;
    const at = Array.from(chain[k - 1].locIndex);
    const now = new Float64Array(n);
    for (let d = 0; d < n; d++) now[d] = at.reduce((m, c) => Math.min(m, cost(d, c)), Infinity);
    let pick = -1;
    let most = -1;
    for (let c = 0; c < nC; c++) {
      if (at.includes(c)) continue;
      let cut = 0;
      for (let d = 0; d < n; d++) cut += Math.max(0, now[d] - cost(d, c));
      if (cut > most) {
        most = cut;
        pick = c;
      }
    }
    const lim = limits(k);
    const improve = (start) => optimize(anchors, k, start, knee, lim);
    chain.push(gather(improve(nearest(n, [...at, Math.max(0, pick)], cost, lim.cap)), k, anchors.apart, lim.cap, improve));
  }
  return renumber(chain[N], anchors);
}

/**
 * 수배전반 한 대에 다 물릴 수 있는 구역인데 여러 대에 갈려 있으면, 그 가운데 한 대로 모은 뒤 다시 다듬어 본다.
 * 거리 비용이 줄 때만 받아들인다(한 대씩 옮기는 것만으로는 빠져나오지 못하는 자리를 벗어나게 한다).
 */
function gather(sol, N, zoneOf, cap, improve) {
  const zones = new Map();
  zoneOf.forEach((k, d) => {
    if (!zones.has(k)) zones.set(k, []);
    zones.get(k).push(d);
  });
  const small = [...zones.values()].filter((ids) => ids.length > 1 && ids.length <= cap);
  let best = sol;
  for (let round = 0; round < 3; round++) {
    const before = best;
    for (const ids of small) {
      for (const s of new Set(ids.map((d) => best.assign[d]))) {
        const start = Int32Array.from(best.assign);
        for (const d of ids) start[d] = s;
        const size = new Int32Array(N);
        for (const q of start) size[q]++;
        if (size.some((q) => q < 1 || q > cap)) continue;
        const q = improve(start);
        if (q.cost < best.cost - 1e-6) best = q;
      }
    }
    if (best === before) break;
  }
  return best;
}

/** 기기를 가까운 자리에 물린다. 자리마다 cap 대까지이고, 다음으로 가까운 자리가 많이 먼 기기부터 정한다. 빈 자리는 남기지 않는다 */
function nearest(n, locs, cost, cap) {
  const assign = new Int32Array(n);
  const size = new Int32Array(locs.length);
  const order = Array.from({ length: n }, (_, d) => {
    const v = locs.map((c) => cost(d, c)).sort((a, b) => a - b);
    return { d, regret: v.length > 1 ? v[1] - v[0] : 0 };
  }).sort((a, b) => b.regret - a.regret || a.d - b.d);
  for (const { d } of order) {
    let best = -1;
    for (let s = 0; s < locs.length; s++) if (size[s] < cap && (best < 0 || cost(d, locs[s]) < cost(d, locs[best]))) best = s;
    assign[d] = best;
    size[best]++;
  }
  for (let s = 0; s < locs.length; s++) {
    if (size[s]) continue;
    let best = -1;
    for (let d = 0; d < n; d++) if (size[assign[d]] > 1 && (best < 0 || cost(d, locs[s]) < cost(best, locs[s]))) best = d;
    if (best < 0) continue;
    size[assign[best]]--;
    assign[best] = s;
    size[s]++;
  }
  return assign;
}

/** 계산 결과가 저압 모선 · 허용전류 · 전압강하 한도를 모두 지키는가 */
export function withinLimits(r) {
  const p = r.params;
  const bus = p.inverter.type === 'central' ? 0 : (r.totals.stationKvaMax * 1000) / (Math.sqrt(3) * p.inverter.acVoltage);
  return bus <= BUS_MAX_A && Object.values(r.stat).every((s) => !s.failAmp && !s.failVd);
}

/**
 * 총비용이 가장 낮은 수배전반 수를 찾는다: from 에서 위로, 이어서 아래로 한 대씩 옮겨 보며 세 번 잇따라 나아지지 않으면 그만둔다.
 * 한도를 넘는 대수는 한도를 지키는 대수가 있는 한 고르지 않는다.
 * @param run (대수) => { total: 총비용, ok: 한도를 지키는가 }
 * @param opts {{ max: number, until?: number }} until(ms 시각)이 지나면 그때까지 찾은 것을 돌려준다
 */
export function cheapestCount(run, from, { max, until = Infinity }) {
  const start = Math.max(1, Math.min(max, Math.round(from) || 1));
  let best = { n: start, ...run(start) };
  for (const step of [1, -1]) {
    let miss = 0;
    for (let n = start + step; n >= 1 && n <= max && miss < 3 && Date.now() < until; n += step) {
      const q = { n, ...run(n) };
      if (q.ok !== best.ok ? q.ok : q.total < best.total) {
        best = q;
        miss = 0;
      } else miss += 1;
    }
  }
  return best;
}
