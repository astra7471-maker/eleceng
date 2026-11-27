// 케이블이 지나갈 수 있는 길(도로·외곽·행 통로)을 선분 집합으로 들고 있다가
// 그래프로 바꿔 최단경로를 구한다. 노드는 선분 위의 점이고, 같은 선분 위에서
// 이웃한 노드끼리가 간선이 된다.

import { MinHeap } from './heap.js';

export const NODE_TOL = 1e-3; // 같은 지점으로 보는 허용오차 (m)

export class RoadNet {
  constructor() {
    this.nx = [];
    this.ny = [];
    /** @type {{ax:number,ay:number,bx:number,by:number,len:number,kind:string,pts:{t:number,id:number}[]}[]} */
    this.lines = [];
    /** 같은 자리에 놓인 서로 다른 노드를 잇는 0 m 링크 */
    this.links = [];
    this._csr = null;
  }

  get nodeCount() {
    return this.nx.length;
  }

  addNode(x, y) {
    this.nx.push(x);
    this.ny.push(y);
    this._csr = null;
    return this.nx.length - 1;
  }

  /** 선분을 추가한다. 끝점 노드를 주면 그 노드를 쓰고, 없으면 새로 만든다. */
  addLine(ax, ay, bx, by, kind, aId = -1, bId = -1) {
    const len = Math.hypot(bx - ax, by - ay);
    if (aId < 0) aId = this.addNode(ax, ay);
    if (bId < 0) bId = this.addNode(bx, by);
    this.lines.push({ ax, ay, bx, by, len, kind, pts: [{ t: 0, id: aId }, { t: len, id: bId }] });
    this._csr = null;
    return this.lines.length - 1;
  }

  /**
   * 선 li 의 시작점에서 t (m) 떨어진 곳에 노드를 건다.
   * id 를 주면 그 노드를 걸고, 없으면 그 자리에 있던 노드를 돌려주거나 새로 만든다.
   */
  attach(li, t, id = -1) {
    const L = this.lines[li];
    if (t < 0) t = 0;
    else if (t > L.len) t = L.len;
    const pts = L.pts;
    let lo = 0;
    let hi = pts.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (pts[m].t < t) lo = m + 1;
      else hi = m;
    }
    let hit = -1;
    if (lo < pts.length && pts[lo].t - t <= NODE_TOL) hit = lo;
    else if (lo > 0 && t - pts[lo - 1].t <= NODE_TOL) hit = lo - 1;
    if (hit >= 0) {
      const ex = pts[hit].id;
      if (id >= 0 && id !== ex) {
        this.links.push([ex, id]);
        this._csr = null;
        return id;
      }
      return ex;
    }
    if (id < 0) {
      const f = L.len > 0 ? t / L.len : 0;
      id = this.addNode(L.ax + (L.bx - L.ax) * f, L.ay + (L.by - L.ay) * f);
    }
    pts.splice(lo, 0, { t, id });
    this._csr = null;
    return id;
  }

  /** 점을 선 li 에 투영했을 때의 t (선분 범위로 자름) */
  project(li, x, y) {
    const L = this.lines[li];
    if (L.len <= 0) return 0;
    const t = ((x - L.ax) * (L.bx - L.ax) + (y - L.ay) * (L.by - L.ay)) / L.len;
    return t < 0 ? 0 : t > L.len ? L.len : t;
  }

  pointAt(li, t) {
    const L = this.lines[li];
    const f = L.len > 0 ? t / L.len : 0;
    return [L.ax + (L.bx - L.ax) * f, L.ay + (L.by - L.ay) * f];
  }

  /** kinds 에 속한 선 가운데 (x, y) 에서 가장 가까운 지점 */
  nearest(x, y, kinds) {
    let best = null;
    for (let li = 0; li < this.lines.length; li++) {
      const L = this.lines[li];
      if (kinds && !kinds.includes(L.kind)) continue;
      const t = this.project(li, x, y);
      const [px, py] = this.pointAt(li, t);
      const d = Math.hypot(px - x, py - y);
      if (!best || d < best.d) best = { li, t, x: px, y: py, d };
    }
    return best;
  }

  /** 수평선 y 와 만나는 (kinds) 선들의 교차점, x 오름차순 */
  crossingsAtY(y, kinds) {
    const out = [];
    for (let li = 0; li < this.lines.length; li++) {
      const L = this.lines[li];
      if (!kinds.includes(L.kind)) continue;
      const y1 = L.ay;
      const y2 = L.by;
      if (y1 === y2) continue;
      if ((y1 <= y && y2 >= y) || (y2 <= y && y1 >= y)) {
        const f = (y - y1) / (y2 - y1);
        out.push({ x: L.ax + f * (L.bx - L.ax), li, t: f * L.len });
      }
    }
    out.sort((a, b) => a.x - b.x);
    return out;
  }

  /** kinds 에 속한 선 위에 놓인 노드 id 목록(중복 제거) */
  nodesOn(kinds) {
    const seen = new Set();
    for (const L of this.lines) {
      if (!kinds.includes(L.kind)) continue;
      for (const p of L.pts) seen.add(p.id);
    }
    return Array.from(seen);
  }

  _build() {
    const n = this.nx.length;
    const eu = [];
    const ev = [];
    const ew = [];
    for (const L of this.lines) {
      const p = L.pts;
      for (let k = 0; k + 1 < p.length; k++) {
        if (p[k].id === p[k + 1].id) continue;
        eu.push(p[k].id);
        ev.push(p[k + 1].id);
        ew.push(p[k + 1].t - p[k].t);
      }
    }
    for (const [a, b] of this.links) {
      eu.push(a);
      ev.push(b);
      ew.push(0);
    }
    const m = eu.length;
    const start = new Int32Array(n + 1);
    for (let i = 0; i < m; i++) {
      start[eu[i] + 1]++;
      start[ev[i] + 1]++;
    }
    for (let i = 0; i < n; i++) start[i + 1] += start[i];
    const fill = start.slice(0, n);
    const to = new Int32Array(2 * m);
    const w = new Float64Array(2 * m);
    for (let i = 0; i < m; i++) {
      let k = fill[eu[i]]++;
      to[k] = ev[i];
      w[k] = ew[i];
      k = fill[ev[i]]++;
      to[k] = eu[i];
      w[k] = ew[i];
    }
    this._csr = { start, to, w, n };
    return this._csr;
  }

  /** src 에서 모든 노드까지의 최단거리. prev 는 src 쪽으로 한 칸 가는 노드. */
  dijkstra(src) {
    const { start, to, w, n } = this._csr || this._build();
    const dist = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const heap = new MinHeap(256);
    dist[src] = 0;
    heap.push(0, src);
    while (heap.n > 0) {
      const u = heap.pop();
      const du = heap.topKey;
      if (du > dist[u]) continue;
      for (let k = start[u]; k < start[u + 1]; k++) {
        const v = to[k];
        const nd = du + w[k];
        if (nd < dist[v]) {
          dist[v] = nd;
          prev[v] = u;
          heap.push(nd, v);
        }
      }
    }
    return { dist, prev };
  }

  /** node 에서 dijkstra 의 출발점까지 이어지는 노드열 */
  pathTo(prev, node) {
    const out = [node];
    let u = node;
    let guard = this.nx.length + 1;
    while (prev[u] >= 0 && guard-- > 0) {
      u = prev[u];
      out.push(u);
    }
    return out;
  }

  /**
   * 선 li 위 t 지점(노드가 아니어도 됨)에서 dijkstra 출발점까지의 거리.
   * 양옆 노드 중 더 가까운 쪽(via)을 거친다. a·b 는 그 지점을 끼고 있는 두 노드,
   * ext 는 그 지점에서 via 까지의 거리.
   */
  distAt(dist, li, t) {
    const pts = this.lines[li].pts;
    let lo = 0;
    let hi = pts.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (pts[m].t < t) lo = m + 1;
      else hi = m;
    }
    if (lo >= pts.length) lo = pts.length - 1;
    const up = pts[lo];
    const dn = lo > 0 ? pts[lo - 1] : up;
    const dUp = dist[up.id] + Math.abs(up.t - t);
    const dDn = dist[dn.id] + Math.abs(t - dn.t);
    if (dUp <= dDn) return { d: dUp, via: up.id, a: dn.id, b: up.id, ext: Math.abs(up.t - t) };
    return { d: dDn, via: dn.id, a: dn.id, b: up.id, ext: Math.abs(t - dn.t) };
  }

  clone() {
    const c = new RoadNet();
    c.nx = this.nx.slice();
    c.ny = this.ny.slice();
    c.lines = this.lines.map((L) => ({ ...L, pts: L.pts.map((p) => ({ t: p.t, id: p.id })) }));
    c.links = this.links.map((l) => [l[0], l[1]]);
    return c;
  }
}
