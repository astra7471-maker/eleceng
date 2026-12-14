// 도로망 그래프를 만들고, 현장 기기(인버터·접속반)와 변전소를 그 위에 올린다.

import { scanX, scanY } from './geometry.js';
import { NODE_TOL, RoadNet } from './network.js';

export const ROAD_KINDS = ['perim', 'v', 'h'];

/**
 * 외곽(부지 경계) + 제외 구역 둘레 + 남북 도로 + 동서 도로로 이루어진 그래프.
 * 도로는 부지 안쪽이면서 제외 구역 바깥인 구간에만 놓이고, 끝은 경계나 제외 구역 둘레에 이어진다.
 * layout.roadCutsV / roadCutsH 가 있으면(도로와 같은 차례의 [시작, 끝] 구간 목록) 그 구간에는 도로를 놓지 않는다.
 * 끊긴 끝은 그 자리를 가로지르는 도로에 이어진다.
 */
export function buildNetwork(layout) {
  const net = new RoadNet();
  const rings = [layout.poly, ...(layout.holes || [])];
  const ringLines = rings.map((poly) => {
    const n = poly.length;
    const vNode = poly.map(([x, y]) => net.addNode(x, y));
    const lines = [];
    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % n];
      lines.push(net.addLine(a[0], a[1], b[0], b[1], 'perim', vNode[i], vNode[(i + 1) % n]));
    }
    return lines;
  });
  const onEdge = (c, x, y) => net.attach(ringLines[c.ri][c.edge], Math.hypot(x - rings[c.ri][c.edge][0], y - rings[c.ri][c.edge][1]));
  // 주사선을 따라가며 '부지 안 & 제외 구역 밖'인 구간을 뽑는다
  const spans = (scan, at) => {
    const ev = [];
    rings.forEach((poly, ri) => {
      for (const c of scan(poly, at)) ev.push({ v: c.v, ri, edge: c.edge });
    });
    ev.sort((p, q) => p.v - q.v);
    const inHole = new Array(rings.length).fill(false);
    let inSite = false;
    let depth = 0;
    let start = null;
    const out = [];
    for (const e of ev) {
      const was = inSite && depth === 0;
      if (e.ri === 0) inSite = !inSite;
      else {
        inHole[e.ri] = !inHole[e.ri];
        depth += inHole[e.ri] ? 1 : -1;
      }
      const now = inSite && depth === 0;
      if (!was && now) start = e;
      else if (was && !now && start) {
        if (e.v - start.v >= 1) out.push({ a: start, b: e });
        start = null;
      }
    }
    return out;
  };

  // [lo, hi] 에서 끊는 구간을 덜어 낸 조각들: [시작, 끝, 시작이 끊긴 자리인가, 끝이 끊긴 자리인가]
  const pieces = (lo, hi, cuts) => {
    if (!cuts || !cuts.length) return [[lo, hi, false, false]];
    const list = cuts
      .map(([a, b]) => [Math.max(lo, a), Math.min(hi, b)])
      .filter(([a, b]) => b - a > NODE_TOL)
      .sort((p, q) => p[0] - q[0]);
    const out = [];
    let at = lo;
    let cutStart = false;
    for (const [a, b] of list) {
      if (a - at > NODE_TOL) out.push([at, a, cutStart, true]);
      if (b > at) {
        at = b;
        cutStart = true;
      }
    }
    if (hi - at > NODE_TOL) out.push([at, hi, cutStart, false]);
    return out;
  };
  const ends = (li, c0, c1) => {
    const pts = net.lines[li].pts;
    return { n0: c0 ? pts[0].id : -1, n1: c1 ? pts[pts.length - 1].id : -1 };
  };

  const vLines = [];
  layout.roadsV.forEach((x, i) => {
    const cuts = layout.roadCutsV ? layout.roadCutsV[i] : null;
    for (const { a, b } of spans(scanY, x)) {
      for (const [y0, y1, c0, c1] of pieces(a.v, b.v, cuts)) {
        const li = net.addLine(x, y0, x, y1, 'v', c0 ? -1 : onEdge(a, x, a.v), c1 ? -1 : onEdge(b, x, b.v));
        vLines.push({ li, x, y0, y1, ...ends(li, c0, c1) });
      }
    }
  });
  layout.roadsH.forEach((y, i) => {
    const cuts = layout.roadCutsH ? layout.roadCutsH[i] : null;
    for (const { a, b } of spans(scanX, y)) {
      for (const [x0, x1, c0, c1] of pieces(a.v, b.v, cuts)) {
        const li = net.addLine(x0, y, x1, y, 'h', c0 ? -1 : onEdge(a, a.v, y), c1 ? -1 : onEdge(b, b.v, y));
        const H = ends(li, c0, c1);
        for (const V of vLines) {
          const inX = V.x > x0 + NODE_TOL && V.x < x1 - NODE_TOL;
          const inY = y > V.y0 + NODE_TOL && y < V.y1 - NODE_TOL;
          if (inX && inY) {
            const id = net.attach(V.li, y - V.y0);
            net.attach(li, V.x - x0, id);
            continue;
          }
          // 끊긴 남북 선의 끝이 이 동서 선 위에 있거나, 끊긴 동서 선의 끝이 그 남북 선 위에 있으면 거기서 잇는다
          const vEnd = V.n0 >= 0 && Math.abs(y - V.y0) <= NODE_TOL ? V.n0 : V.n1 >= 0 && Math.abs(y - V.y1) <= NODE_TOL ? V.n1 : -1;
          const hEnd = H.n0 >= 0 && Math.abs(V.x - x0) <= NODE_TOL ? H.n0 : H.n1 >= 0 && Math.abs(V.x - x1) <= NODE_TOL ? H.n1 : -1;
          if (inX && vEnd >= 0) net.attach(li, V.x - x0, vEnd);
          else if (inY && hEnd >= 0) net.attach(V.li, y - V.y0, hEnd);
        }
      }
    }
  });
  return net;
}

/** 변전소(연계점) 목표 좌표 */
export function substationTarget(spec, layout) {
  const bb = layout.bbox;
  const mx = (bb.minX + bb.maxX) / 2;
  const my = (bb.minY + bb.maxY) / 2;
  switch (spec.preset) {
    case 'N':
      return [mx, bb.maxY];
    case 'E':
      return [bb.maxX, my];
    case 'W':
      return [bb.minX, my];
    case 'SW':
      return [bb.minX, bb.minY];
    case 'SE':
      return [bb.maxX, bb.minY];
    case 'NW':
      return [bb.minX, bb.maxY];
    case 'NE':
      return [bb.maxX, bb.maxY];
    case 'C': {
      // 배치된 어레이의 중심
      let sx = 0;
      let sy = 0;
      for (const t of layout.tables) {
        sx += (t.x0 + t.x1) / 2;
        sy += t.y;
      }
      const k = layout.tables.length || 1;
      return [sx / k, sy / k];
    }
    case 'custom':
      return [Number(spec.x) || 0, Number(spec.y) || 0];
    default:
      return [mx, bb.minY];
  }
}

/** (x, y) 를 가장 가까운 도로 위 지점으로 옮겨 노드로 만든다. */
export function snapToRoad(net, x, y) {
  const hit = net.nearest(x, y, ROAD_KINDS);
  const node = net.attach(hit.li, hit.t);
  return { node, x: net.nx[node], y: net.ny[node] };
}

/**
 * 현장 기기 위치를 정하고 그래프에 건다.
 *  - center  : 묶음 중심에 가장 가까운 테이블 끝(어레이 내부). 행 통로를 따라 도로로 나간다.
 *  - roadside: 그 행이 만나는 남북 도로(또는 외곽) 중 묶음 중심에 가까운 쪽.
 *  - station : 기기는 수배전반 옆에 모이지만, 군집 계산용 기준점은 roadside 와 같다.
 *  - auto    : 묶음 중심과 도로 사이에서 (DC 스트링 비용 + 집전 케이블·트렌치 비용)이 가장 작은 지점.
 * @param unit {{dcPerM:number, colPerM:number}} auto 배치에 쓰는 단위 비용.
 *   dcPerM = 스트링 1회로를 경로 1 m 늘릴 때의 비용, colPerM = 집전 회로(+ 행 통로 트렌치) 1 m 의 비용
 */
export function placeDevices(p, layout, grouping, net, unit = null) {
  const mode = p.inverter.placement;
  const { tables } = layout;
  const step = layout.dims.tableLen + p.layout.tableGap;
  const crossCache = new Map();
  const crossAt = (y) => {
    const key = Math.round(y * 1000);
    let c = crossCache.get(key);
    if (!c) {
      c = net.crossingsAtY(y, ['v', 'perim']);
      crossCache.set(key, c);
    }
    return c;
  };
  const rowLines = new Map();
  const devices = [];

  for (const g of grouping.groups) {
    // 묶음 중심에 가장 가까운 소속 테이블
    let best = -1;
    let bestD = Infinity;
    for (const m of g.tables) {
      const T = tables[m.t];
      const d = Math.abs((T.x0 + T.x1) / 2 - g.cx) + Math.abs(T.y - g.cy);
      if (d < bestD) {
        bestD = d;
        best = m.t;
      }
    }
    const T = tables[best];
    const access = rowAccess(crossAt(T.y), T.x0, T.x1);
    // 필지로 나눈 배치: 한 필지의 기기는 모두 같은 쪽 둑에 두고, 이웃한 두 필지가 한 둑을 함께 쓰게 한다
    // (짝수 번째 필지는 동쪽 둑, 홀수 번째는 서쪽 둑). 그래야 기기와 수배전반이 한 줄에 모여 저압 케이블과 트렌치가 짧다.
    const side = g.cell !== undefined ? (T.band % 2 === 0 ? access.east : access.west) : Math.abs(g.cx - access.west.x) <= Math.abs(g.cx - access.east.x) ? access.west : access.east;
    const xCenter = Math.abs(g.cx - T.x0) <= Math.abs(g.cx - T.x1) ? T.x0 : T.x1;
    let x;
    if (mode === 'center') x = xCenter;
    else if (mode === 'auto' && unit) x = bestPosition(g, tables, T.y, xCenter, side.x, step, unit);
    else x = side.x;

    let node;
    let rx; // 케이블이 나가는 도로의 x (군집 초기 분할에 쓴다)
    let li = -1; // 기기가 놓인 도로·외곽 선 (어레이 내부면 -1)
    if (Math.abs(x - side.x) < 1e-6) {
      x = side.x;
      rx = side.x;
      li = side.li;
      node = net.attach(side.li, side.t);
    } else {
      rx = mode === 'center' ? (Math.abs(x - access.west.x) <= Math.abs(x - access.east.x) ? access.west.x : access.east.x) : side.x;
      const key = `${Math.round(T.y * 1000)}|${Math.round(access.west.x * 1000)}`;
      let row = rowLines.get(key);
      if (!row) {
        const nw = net.attach(access.west.li, access.west.t);
        const ne = net.attach(access.east.li, access.east.t);
        row = { li: net.addLine(access.west.x, T.y, access.east.x, T.y, 'row', nw, ne), x0: access.west.x };
        rowLines.set(key, row);
      }
      node = net.attach(row.li, x - row.x0);
    }
    devices.push({ id: g.id, x, y: T.y, rx, li, node, strings: g.strings, tables: g.tables, cell: g.cell });
  }
  return { devices, crossAt };
}

/**
 * 묶음 중심(xCenter)에서 도로(xRoad)까지 테이블 한 칸씩 옮겨 보며 비용이 가장 작은 x 를 고른다.
 * 도로 쪽으로 갈수록 DC 스트링은 길어지고 집전 케이블과 행 통로 트렌치는 짧아진다.
 */
function bestPosition(g, tables, y, xCenter, xRoad, step, unit) {
  const dir = xRoad < xCenter ? -1 : 1;
  const cands = [xRoad]; // 비용이 같으면 접근하기 쉬운 도로 쪽을 고르도록 도로부터 본다
  const n = Math.max(0, Math.floor(Math.abs(xRoad - xCenter) / step + 1e-9));
  for (let k = n; k >= 0; k--) {
    const x = xCenter + dir * k * step;
    if (Math.abs(x - xRoad) > 1e-6) cands.push(x);
  }
  let best = xRoad;
  let bestCost = Infinity;
  for (const x of cands) {
    let dc = 0;
    for (const m of g.tables) {
      const T = tables[m.t];
      const xt = x <= T.x0 ? T.x0 : x >= T.x1 ? T.x1 : x;
      dc += m.n * (Math.abs(xt - x) + Math.abs(T.y - y));
    }
    const cost = dc * unit.dcPerM + Math.abs(x - xRoad) * unit.colPerM;
    if (cost < bestCost - 1e-9) {
      bestCost = cost;
      best = x;
    }
  }
  return best;
}

/** 한 행에서 테이블 양쪽으로 가장 가까운 도로(외곽 포함) 교차점 */
export function rowAccess(crossings, x0, x1) {
  let west = null;
  let east = null;
  for (const c of crossings) {
    if (c.x <= x0 + 1e-6) west = c;
    else if (c.x >= x1 - 1e-6) {
      east = c;
      break;
    }
  }
  // 부지 경계가 복잡해 한쪽을 못 찾으면 있는 쪽을 같이 쓴다.
  if (!west) west = east || crossings[0];
  if (!east) east = west || crossings[crossings.length - 1];
  return { west, east };
}
