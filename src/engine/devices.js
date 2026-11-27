// 도로망 그래프를 만들고, 현장 기기(인버터·접속반)와 변전소를 그 위에 올린다.

import { scanX, scanY } from './geometry.js';
import { NODE_TOL, RoadNet } from './network.js';

export const ROAD_KINDS = ['perim', 'v', 'h'];

/** 외곽(부지 경계) + 남북 도로 + 동서 도로로 이루어진 그래프 */
export function buildNetwork(layout) {
  const net = new RoadNet();
  const poly = layout.poly;
  const n = poly.length;
  const vNode = poly.map(([x, y]) => net.addNode(x, y));
  const perim = [];
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    perim.push(net.addLine(a[0], a[1], b[0], b[1], 'perim', vNode[i], vNode[(i + 1) % n]));
  }
  const onEdge = (edge, x, y) => net.attach(perim[edge], Math.hypot(x - poly[edge][0], y - poly[edge][1]));

  const vLines = [];
  for (const x of layout.roadsV) {
    const cr = scanY(poly, x);
    for (let k = 0; k + 1 < cr.length; k += 2) {
      const a = cr[k];
      const b = cr[k + 1];
      if (b.v - a.v < 1) continue;
      const li = net.addLine(x, a.v, x, b.v, 'v', onEdge(a.edge, x, a.v), onEdge(b.edge, x, b.v));
      vLines.push({ li, x, y0: a.v, y1: b.v });
    }
  }
  for (const y of layout.roadsH) {
    const cr = scanX(poly, y);
    for (let k = 0; k + 1 < cr.length; k += 2) {
      const a = cr[k];
      const b = cr[k + 1];
      if (b.v - a.v < 1) continue;
      const li = net.addLine(a.v, y, b.v, y, 'h', onEdge(a.edge, a.v, y), onEdge(b.edge, b.v, y));
      for (const V of vLines) {
        if (V.x > a.v + NODE_TOL && V.x < b.v - NODE_TOL && y > V.y0 + NODE_TOL && y < V.y1 - NODE_TOL) {
          const id = net.attach(V.li, y - V.y0);
          net.attach(li, V.x - a.v, id);
        }
      }
    }
  }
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
 */
export function placeDevices(p, layout, grouping, net) {
  const mode = p.inverter.placement;
  const { tables } = layout;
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
    let x;
    let node;
    let rx; // 케이블이 나가는 도로의 x (군집 초기 분할에 쓴다)
    let li = -1; // 기기가 놓인 도로·외곽 선 (어레이 내부면 -1)
    if (mode === 'center') {
      x = Math.abs(g.cx - T.x0) <= Math.abs(g.cx - T.x1) ? T.x0 : T.x1;
      rx = Math.abs(x - access.west.x) <= Math.abs(x - access.east.x) ? access.west.x : access.east.x;
      const key = `${Math.round(T.y * 1000)}|${Math.round(access.west.x * 1000)}`;
      let row = rowLines.get(key);
      if (!row) {
        const nw = net.attach(access.west.li, access.west.t);
        const ne = net.attach(access.east.li, access.east.t);
        row = { li: net.addLine(access.west.x, T.y, access.east.x, T.y, 'row', nw, ne), x0: access.west.x };
        rowLines.set(key, row);
      }
      node = net.attach(row.li, x - row.x0);
    } else {
      const side = Math.abs(g.cx - access.west.x) <= Math.abs(g.cx - access.east.x) ? access.west : access.east;
      x = side.x;
      rx = side.x;
      li = side.li;
      node = net.attach(side.li, side.t);
    }
    devices.push({ id: g.id, x, y: T.y, rx, li, node, strings: g.strings, tables: g.tables });
  }
  return { devices, crossAt };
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
