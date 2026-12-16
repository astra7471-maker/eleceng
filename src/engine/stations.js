// 현장 기기를 22.9kV 수배전반(변압기) 단위로 나누고, 각 수배전반 위치를 정한다.
//
// 용량이 고른(기기 수 차이 1 이하) 군집을 만들되, 기기~수배전반 도로망 거리의 합이
// 줄어드는 방향으로 위치(1-중앙값)와 배정을 번갈아 고친다.

import { isApart, placeApart } from './apart.js';
import { buildNetwork, placeDevices, ROAD_KINDS } from './devices.js';

const MAX_CANDIDATES = 900;
const CANDIDATE_STEP = 25; // 도로를 따라 수배전반 후보 지점을 두는 간격 (m)

/**
 * 도로(외곽 포함)를 따라 일정 간격으로 수배전반 후보 지점을 만든다.
 * 기존 노드(교차점·기기가 붙은 자리)만 후보로 쓰면, 수배전반이 많은 단지(1~2 MW 단위로 나눈 단지 등)에서
 * 후보가 모자라 같은 자리를 고른 수배전반이 먼 곳으로 밀려나 저압 케이블이 크게 늘어난다.
 */
function addRoadCandidates(net, step) {
  const n = net.lines.length;
  for (let li = 0; li < n; li++) {
    const L = net.lines[li];
    if (!ROAD_KINDS.includes(L.kind) || !(L.len > step * 1.5)) continue;
    const k = Math.round(L.len / step);
    for (let i = 1; i < k; i++) net.attach(li, (L.len * i) / k);
  }
}

/** 후보 지점이 너무 많으면 격자 칸마다 하나씩만 남긴다. */
function thinCandidates(net, nodes, max) {
  if (nodes.length <= max) return nodes;
  let cell = 10;
  for (;;) {
    const seen = new Map();
    for (const id of nodes) {
      const key = `${Math.floor(net.nx[id] / cell)},${Math.floor(net.ny[id] / cell)}`;
      if (!seen.has(key)) seen.set(key, id);
    }
    if (seen.size <= max) return Array.from(seen.values());
    cell *= 1.4;
  }
}

/** 기기가 있는 구역: 물린 스트링이 가장 많은 구역(작은 구역은 이웃 구역과 기기를 함께 쓸 수 있다) */
function zoneOfDevice(d, tables) {
  const n = new Map();
  for (const q of d.tables) n.set(tables[q.t].block, (n.get(tables[q.t].block) || 0) + q.n);
  return [...n].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

/**
 * 도로망 + 기기 기준점 + 거리 행렬.
 * D[d][c] = 기기 d 에서 수배전반 후보 지점 cand[c] 까지의 도로망 거리.
 * apart[d] = 떨어진 구역이 여럿인 도면 배치에서 기기 d 가 있는 구역의 번호(그런 배치가 아니면 apart 는 null).
 */
export function buildAnchors(p, layout, grouping, unit = null) {
  const net = buildNetwork(layout);
  const { devices, crossAt } = placeDevices(p, layout, grouping, net, unit);
  addRoadCandidates(net, CANDIDATE_STEP);
  const cand = thinCandidates(net, net.nodesOn(ROAD_KINDS), MAX_CANDIDATES);
  const n = devices.length;
  const nC = cand.length;
  const D = new Array(n);
  if (n <= nC) {
    for (let d = 0; d < n; d++) {
      const dist = net.dijkstra(devices[d].node).dist;
      const row = new Float32Array(nC);
      for (let c = 0; c < nC; c++) row[c] = dist[cand[c]];
      D[d] = row;
    }
  } else {
    for (let d = 0; d < n; d++) D[d] = new Float32Array(nC);
    for (let c = 0; c < nC; c++) {
      const dist = net.dijkstra(cand[c]).dist;
      for (let d = 0; d < n; d++) D[d][c] = dist[devices[d].node];
    }
  }
  const apart = isApart(p, layout.drawing) ? devices.map((d) => zoneOfDevice(d, layout.tables)) : null;
  return { net, devices, cand, D, crossAt, apart };
}

/**
 * @returns {{ N:number, assign:Int32Array, loc:Int32Array, locIndex:Int32Array, cost:number }}
 *   assign[d] = 기기 d 가 속한 수배전반, loc[s] = 수배전반 s 가 놓인 노드,
 *   locIndex[s] = 그 노드의 후보 번호(cand 의 인덱스), cost = Σ 스트링 수 × 거리 비용
 * @param knee 이 길이를 넘는 회로에 벌점을 주는 기준(m). 생략하면 거리 합만 본다.
 */
/**
 * 필지로 나눈 배치: 수배전반은 필지(발전소)마다 하나이고 그 필지의 기기만 물린다.
 * 배정은 정해져 있으므로 자리(기기까지 도로망 거리의 합이 가장 작은 후보 지점)만 고른다.
 */
function placeStationsByCell(anchors, knee) {
  const { devices } = anchors;
  const cells = Array.from(new Set(devices.map((d) => d.cell))).sort((a, b) => a - b);
  const index = new Map(cells.map((c, i) => [c, i]));
  const start = Int32Array.from(devices, (d) => index.get(d.cell));
  return renumber(optimize(anchors, cells.length, start, knee, null, true), anchors);
}

export function placeStations(p, anchors, knee = Infinity) {
  const { devices } = anchors;
  if (devices.length && devices[0].cell !== undefined) return placeStationsByCell(anchors, knee);
  // 떨어진 구역이 여럿인 도면 배치: 크기를 고르게 맞추지 않고 구역에 맞춰 나눈다
  if (devices.length && anchors.apart) return placeApart(p, anchors, knee, { optimize, renumber });
  const n = devices.length;
  const N = Math.max(1, Math.min(n, p.station.count));
  // 지역 탐색은 출발점에 따라 결과가 달라지므로, 성격이 다른 초기 분할 세 가지에서
  // 각각 출발해 가장 좋은 것을 쓴다.
  // 단위 발전소로 나눈 단지는 발전소(수배전반)마다 기기 수가 같아야 하므로 편차를 허용하지 않는다
  const limits = sizeLimits(n, N, p.station.plants > 0 ? 0 : (p.station.balanceTol || 0) / 100);
  const starts = [chunkStart(n, N, null), chunkStart(n, N, roadOrder(devices)), bisectStart(devices, N)];
  if (N > 1 && n <= 1200) {
    // 서로 멀리 떨어진 기기에서 씨앗을 뽑는 분할을 모서리·중앙 다섯 군데에서 시작해 본다.
    const pick = (score) => devices.reduce((b, d, i) => (score(d) < score(devices[b]) ? i : b), 0);
    const cx = devices.reduce((sum, d) => sum + d.x, 0) / n;
    const cy = devices.reduce((sum, d) => sum + d.y, 0) / n;
    const firsts = new Set([
      pick((d) => d.x + d.y),
      pick((d) => -d.x - d.y),
      pick((d) => d.x - d.y),
      pick((d) => d.y - d.x),
      pick((d) => Math.abs(d.x - cx) + Math.abs(d.y - cy)),
    ]);
    for (const f of firsts) starts.push(seedStart(anchors, N, f));
  }
  let best = null;
  for (const start of starts) {
    const sol = optimize(anchors, N, start, knee, limits);
    if (!best || sol.cost < best.cost - 1e-6) best = sol;
  }
  // 수배전반 번호를 위치 순서(서→동, 남→북)로 다시 매긴다.
  return renumber(best, anchors);
}

/**
 * 수배전반 1대에 물릴 수 있는 기기 수의 범위.
 * tol = 0 이면 완전히 고르게(차이 1 이하), 0.1 이면 평균의 ±10% 까지 허용한다.
 */
export function sizeLimits(n, N, tol) {
  const avg = n / N;
  const cap = Math.max(Math.ceil(avg), Math.floor(avg * (1 + tol) + 1e-9));
  const minSize = Math.max(1, Math.min(Math.floor(avg), Math.ceil(avg * (1 - tol) - 1e-9)));
  return { cap, minSize };
}

/** order 순서대로 N 등분 (order 가 없으면 기기 번호 순 = 띠를 따라 지그재그) */
function chunkStart(n, N, order) {
  const assign = new Int32Array(n);
  for (let i = 0; i < n; i++) assign[order ? order[i] : i] = Math.min(N - 1, Math.floor((i * N) / n));
  return assign;
}

/** 기기를 '케이블이 나가는 도로' 별로 모으고, 도로를 따라 남↔북 지그재그로 줄 세운다. */
function roadOrder(devices) {
  const xs = Array.from(new Set(devices.map((d) => Math.round(d.rx)))).sort((a, b) => a - b);
  const rank = new Map(xs.map((x, i) => [x, i]));
  const order = devices.map((_, i) => i);
  order.sort((a, b) => {
    const ra = rank.get(Math.round(devices[a].rx));
    const rb = rank.get(Math.round(devices[b].rx));
    if (ra !== rb) return ra - rb;
    return ra % 2 === 0 ? devices[a].y - devices[b].y : devices[b].y - devices[a].y;
  });
  return order;
}

/** 긴 쪽 방향으로 반씩 쪼개 나가는 분할. 군집 크기는 항상 floor(n/N)~ceil(n/N). */
function bisectStart(devices, N) {
  const n = devices.length;
  const cap = Math.ceil(n / N);
  const minSize = Math.floor(n / N);
  const assign = new Int32Array(n);
  let next = 0;
  const split = (idx, k) => {
    if (k === 1) {
      for (const i of idx) assign[i] = next;
      next++;
      return;
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const i of idx) {
      const d = devices[i];
      if (d.x < minX) minX = d.x;
      if (d.x > maxX) maxX = d.x;
      if (d.y < minY) minY = d.y;
      if (d.y > maxY) maxY = d.y;
    }
    const byX = maxX - minX >= maxY - minY;
    idx.sort((a, b) => (byX ? devices[a].x - devices[b].x || devices[a].y - devices[b].y : devices[a].y - devices[b].y || devices[a].x - devices[b].x));
    const k1 = Math.floor(k / 2);
    const k2 = k - k1;
    let n1 = Math.round((idx.length * k1) / k);
    n1 = Math.max(n1, k1 * minSize, idx.length - k2 * cap);
    n1 = Math.min(n1, k1 * cap, idx.length - k2 * minSize);
    split(idx.slice(0, n1), k1);
    split(idx.slice(n1), k2);
  };
  split(devices.map((_, i) => i), N);
  return assign;
}

/**
 * 가장 먼 점 고르기로 씨앗 N 개를 뽑고, 용량을 지키며 가까운 씨앗에 배정한다.
 * 배정은 '가장 가까운 곳과 그다음 곳의 차이(아쉬움)'가 큰 기기부터 한다.
 */
function seedStart(anchors, N, first) {
  const { devices, D } = anchors;
  const n = devices.length;
  const nC = D[0].length;
  const nearestCand = (d) => {
    let best = 0;
    for (let c = 1; c < nC; c++) if (D[d][c] < D[d][best]) best = c;
    return best;
  };
  const seeds = [nearestCand(first)];
  const dmin = new Float64Array(n);
  for (let d = 0; d < n; d++) dmin[d] = D[d][seeds[0]];
  while (seeds.length < N) {
    let far = 0;
    for (let d = 1; d < n; d++) if (dmin[d] > dmin[far]) far = d;
    const c = nearestCand(far);
    seeds.push(c);
    for (let d = 0; d < n; d++) if (D[d][c] < dmin[d]) dmin[d] = D[d][c];
    dmin[far] = -1; // 같은 기기가 다시 뽑히지 않게
  }
  const minSize = Math.floor(n / N);
  const cap = Math.ceil(n / N);
  const assign = new Int32Array(n).fill(-1);
  const size = new Int32Array(N);
  const fill = (limit) => {
    // 남은 기기를 아쉬움이 큰 순서로 처리한다. 자리가 차면 아쉬움이 바뀌므로 몇 번 되돌아본다.
    for (let round = 0; round < 6; round++) {
      const todo = [];
      for (let d = 0; d < n; d++) {
        if (assign[d] >= 0) continue;
        let b1 = -1;
        let b2 = -1;
        for (let s = 0; s < N; s++) {
          if (size[s] >= limit) continue;
          const v = D[d][seeds[s]];
          if (b1 < 0 || v < D[d][seeds[b1]]) {
            b2 = b1;
            b1 = s;
          } else if (b2 < 0 || v < D[d][seeds[b2]]) b2 = s;
        }
        if (b1 < 0) continue;
        todo.push({ d, s: b1, regret: b2 < 0 ? Infinity : D[d][seeds[b2]] - D[d][seeds[b1]] });
      }
      if (!todo.length) return;
      todo.sort((a, b) => b.regret - a.regret);
      let placed = 0;
      for (const t of todo) {
        if (size[t.s] >= limit) continue; // 그새 찼으면 다음 회차에 다시 계산
        assign[t.d] = t.s;
        size[t.s]++;
        placed++;
      }
      if (!placed) return;
    }
  };
  fill(minSize);
  fill(cap);
  // 혹시 남은 기기가 있으면 빈 자리가 있는 가장 가까운 곳에 넣는다.
  for (let d = 0; d < n; d++) {
    if (assign[d] >= 0) continue;
    let best = -1;
    for (let s = 0; s < N; s++) if (size[s] < cap && (best < 0 || D[d][seeds[s]] < D[d][seeds[best]])) best = s;
    if (best < 0) best = 0;
    assign[d] = best;
    size[best]++;
  }
  return assign;
}

/**
 * knee 보다 긴 회로는 전압강하 때문에 굵기가 길이에 비례해 커진다고 보고
 * 비용을 길이의 제곱에 비례하게 매긴다(knee 이하에서는 길이에 비례).
 * lock 이면 start 의 배정을 그대로 두고 자리만 고른다.
 */
function optimize(anchors, N, start, knee = Infinity, limits = null, lock = false) {
  const { devices, D, cand } = anchors;
  const n = devices.length;
  const nC = cand.length;
  const { cap, minSize } = limits || sizeLimits(n, N, 0);
  const w = devices.map((d) => d.strings);
  const assign = Int32Array.from(start);
  const members = Array.from({ length: N }, () => []);
  for (let i = 0; i < n; i++) members[assign[i]].push(i);
  const loc = new Int32Array(N).fill(0);
  const BIG = 1e12;
  const cost = (d, c) => {
    const v = D[d][c];
    if (!(v < BIG)) return BIG;
    return v <= knee ? w[d] * v : (w[d] * v * v) / knee;
  };
  const move = (d, from, to) => {
    const arr = members[from];
    arr.splice(arr.indexOf(d), 1);
    members[to].push(d);
    assign[d] = to;
  };

  for (let iter = 0; iter < 25; iter++) {
    // 1) 군집마다 거리 합이 가장 작은 지점으로 옮긴다.
    let moved = false;
    for (let s = 0; s < N; s++) {
      const mem = members[s];
      if (!mem.length) continue;
      let best = loc[s];
      let bestCost = Infinity;
      for (let c = 0; c < nC; c++) {
        let sum = 0;
        for (let k = 0; k < mem.length && sum < bestCost; k++) sum += cost(mem[k], c);
        if (sum < bestCost) {
          bestCost = sum;
          best = c;
        }
      }
      if (best !== loc[s]) {
        loc[s] = best;
        moved = true;
      }
    }

    // 2) 용량을 지키면서 배정을 고친다: 한 대 옮기기 + 두 대 맞바꾸기. (lock: 배정이 정해진 경우 건너뛴다)
    let changedAny = false;
    for (let pass = 0; pass < (lock ? 0 : 80); pass++) {
      let changed = false;
      for (let d = 0; d < n; d++) {
        const a = assign[d];
        const ca = cost(d, loc[a]);
        // 지금보다 가까운 수배전반들
        for (let b = 0; b < N; b++) {
          if (b === a) continue;
          const gain = ca - cost(d, loc[b]);
          if (gain <= 1e-6) continue;
          if (members[b].length < cap && members[a].length > minSize) {
            move(d, a, b);
            changed = true;
            break;
          }
          // 맞바꿀 상대 찾기: 상대가 잃는 것보다 내가 얻는 것이 커야 한다.
          const mb = members[b];
          let pick = -1;
          let bestNet = 1e-6;
          for (let k = 0; k < mb.length; k++) {
            const d2 = mb[k];
            const net2 = gain + cost(d2, loc[b]) - cost(d2, loc[a]);
            if (net2 > bestNet) {
              bestNet = net2;
              pick = d2;
            }
          }
          if (pick >= 0) {
            move(d, a, b);
            move(pick, b, a);
            changed = true;
            break;
          }
        }
      }
      if (!changed) break;
      changedAny = true;
    }
    if (!moved && !changedAny) break;
  }
  // 두 군집이 같은 지점을 골랐으면 뒤쪽 것을 그다음으로 좋은 빈 지점으로 옮긴다.
  const taken = new Set();
  for (let s = 0; s < N; s++) {
    if (taken.has(loc[s]) && nC > taken.size) {
      const mem = members[s];
      let best = -1;
      let bestCost = Infinity;
      for (let c = 0; c < nC; c++) {
        if (taken.has(c)) continue;
        let sum = 0;
        for (let k = 0; k < mem.length && sum < bestCost; k++) sum += cost(mem[k], c);
        if (sum < bestCost) {
          bestCost = sum;
          best = c;
        }
      }
      if (best >= 0) loc[s] = best;
    }
    taken.add(loc[s]);
  }
  let total = 0;
  for (let d = 0; d < n; d++) total += cost(d, loc[assign[d]]);
  return { N, assign, locIndex: loc, cost: total };
}

function renumber(sol, anchors) {
  const { net, cand } = anchors;
  const N = sol.N;
  const ids = Array.from({ length: N }, (_, s) => s);
  const px = (s) => net.nx[cand[sol.locIndex[s]]];
  const py = (s) => net.ny[cand[sol.locIndex[s]]];
  // 서쪽 열부터, 열 안에서는 남쪽부터. 150 m 폭으로 열을 나눈다.
  ids.sort((a, b) => Math.floor(px(a) / 150) - Math.floor(px(b) / 150) || py(a) - py(b) || px(a) - px(b));
  const map = new Int32Array(N);
  ids.forEach((old, i) => (map[old] = i));
  const assign = Int32Array.from(sol.assign, (s) => map[s]);
  const locIndex = new Int32Array(N);
  const loc = new Int32Array(N);
  for (let s = 0; s < N; s++) {
    locIndex[map[s]] = sol.locIndex[s];
    loc[map[s]] = cand[sol.locIndex[s]];
  }
  return { N, assign, loc, locIndex, cost: sol.cost };
}

/** 테스트·진단용 */
export const _internal = { chunkStart, roadOrder, bisectStart, seedStart, optimize, renumber };
