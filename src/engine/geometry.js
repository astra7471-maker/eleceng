// 평면 기하 유틸리티. 좌표 단위는 m, x = 동쪽, y = 북쪽.

export function polygonArea(poly) {
  let a = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** 반시계 방향으로 정렬한 복사본 */
export function ensureCCW(poly) {
  const out = poly.map((p) => [Number(p[0]), Number(p[1])]);
  return polygonArea(out) < 0 ? out.reverse() : out;
}

export function bboxOf(poly) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of poly) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

export function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function distPointSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function distToBoundary(x, y, poly) {
  let best = Infinity;
  for (let i = 0, n = poly.length; i < n; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % n];
    const d = distPointSeg(x, y, p[0], p[1], q[0], q[1]);
    if (d < best) best = d;
  }
  return best;
}

/**
 * 수평선 y 와 다각형 변의 교차점(x 오름차순).
 * 반열림 규칙을 써서 꼭짓점을 지날 때 교차가 두 번 세어지지 않게 한다.
 */
export function scanX(poly, y) {
  const out = [];
  for (let i = 0, n = poly.length; i < n; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % n];
    if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) {
      out.push({ v: x1 + ((y - y1) / (y2 - y1)) * (x2 - x1), edge: i });
    }
  }
  out.sort((a, b) => a.v - b.v);
  return out;
}

/** 수직선 x 와 다각형 변의 교차점(y 오름차순) */
export function scanY(poly, x) {
  const out = [];
  for (let i = 0, n = poly.length; i < n; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % n];
    if ((x1 <= x && x2 > x) || (x2 <= x && x1 > x)) {
      out.push({ v: y1 + ((x - x1) / (x2 - x1)) * (y2 - y1), edge: i });
    }
  }
  out.sort((a, b) => a.v - b.v);
  return out;
}

/**
 * 축 정렬 사각형이 다각형 안쪽에(경계에서 clearance 이상 떨어져) 들어가는지.
 * 긴 변을 따라 8 m 이하 간격으로 표본점을 찍어 검사한다(개념설계 수준 정밀도).
 */
export function rectInside(poly, x0, y0, x1, y1, clearance = 0) {
  const nx = Math.max(1, Math.ceil((x1 - x0) / 8));
  const ny = Math.max(1, Math.ceil((y1 - y0) / 8));
  const tol = 1e-6;
  const check = (x, y) =>
    pointInPolygon(x, y, poly) && (clearance <= 0 || distToBoundary(x, y, poly) >= clearance - tol);
  for (let i = 0; i <= nx; i++) {
    const x = x0 + ((x1 - x0) * i) / nx;
    if (!check(x, y0) || !check(x, y1)) return false;
  }
  for (let j = 1; j < ny; j++) {
    const y = y0 + ((y1 - y0) * j) / ny;
    if (!check(x0, y) || !check(x1, y)) return false;
  }
  // 오목한 꼭짓점이 사각형 안으로 파고드는 경우
  for (const [vx, vy] of poly) {
    if (vx > x0 - clearance + tol && vx < x1 + clearance - tol && vy > y0 - clearance + tol && vy < y1 + clearance - tol) {
      return false;
    }
  }
  return true;
}

/**
 * 축 정렬 사각형이 다각형(제외 구역)에 닿거나 clearance 안으로 다가가는지.
 * 사각형 둘레와 중심의 표본점, 그리고 다각형 꼭짓점으로 검사한다.
 */
export function rectTouchesPolygon(poly, x0, y0, x1, y1, clearance = 0) {
  const nx = Math.max(1, Math.ceil((x1 - x0) / 8));
  const ny = Math.max(1, Math.ceil((y1 - y0) / 8));
  const hit = (x, y) => pointInPolygon(x, y, poly) || (clearance > 0 && distToBoundary(x, y, poly) < clearance - 1e-6);
  for (let i = 0; i <= nx; i++) {
    const x = x0 + ((x1 - x0) * i) / nx;
    if (hit(x, y0) || hit(x, y1)) return true;
  }
  for (let j = 0; j <= ny; j++) {
    const y = y0 + ((y1 - y0) * j) / ny;
    if (hit(x0, y) || hit(x1, y)) return true;
  }
  if (hit((x0 + x1) / 2, (y0 + y1) / 2)) return true;
  for (const [vx, vy] of poly) {
    if (vx > x0 - clearance && vx < x1 + clearance && vy > y0 - clearance && vy < y1 + clearance) return true;
  }
  return false;
}

/** 다각형 도심 */
export function centroidOf(poly) {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % n];
    const f = x1 * y2 - x2 * y1;
    a += f;
    cx += (x1 + x2) * f;
    cy += (y1 + y2) * f;
  }
  if (Math.abs(a) < 1e-12) return [poly[0][0], poly[0][1]];
  return [cx / (3 * a), cy / (3 * a)];
}

/** 단순 다각형 여부(변끼리 교차하지 않는지) */
export function isSimplePolygon(poly) {
  const n = poly.length;
  if (n < 3) return false;
  const cross = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    for (let j = i + 1; j < n; j++) {
      if (j === i || (j + 1) % n === i || (i + 1) % n === j) continue;
      const c = poly[j];
      const d = poly[(j + 1) % n];
      const d1 = cross(a[0], a[1], b[0], b[1], c[0], c[1]);
      const d2 = cross(a[0], a[1], b[0], b[1], d[0], d[1]);
      const d3 = cross(c[0], c[1], d[0], d[1], a[0], a[1]);
      const d4 = cross(c[0], c[1], d[0], d[1], b[0], b[1]);
      if (d1 * d2 < 0 && d3 * d4 < 0) return false;
    }
  }
  return true;
}

/**
 * 두 선분 (a → b), (c → d) 가 만나는 자리. 만나면 { t, u }(각 선분의 시작에서 잰 비율 0~1), 아니면 null.
 * 끝이 상대 선분에 tol (m) 안으로 닿아 있어도 만나는 것으로 본다. 나란한 선분은 만나지 않는 것으로 본다.
 */
export function segmentsMeet(ax, ay, bx, by, cx, cy, dx, dy, tol = 1e-3) {
  const rx = bx - ax;
  const ry = by - ay;
  const sx = dx - cx;
  const sy = dy - cy;
  const lr = Math.hypot(rx, ry);
  const ls = Math.hypot(sx, sy);
  if (lr <= 0 || ls <= 0) return null;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-9 * lr * ls) return null;
  const qx = cx - ax;
  const qy = cy - ay;
  const t = (qx * sy - qy * sx) / den;
  const u = (qx * ry - qy * rx) / den;
  const et = tol / lr;
  const eu = tol / ls;
  if (t < -et || t > 1 + et || u < -eu || u > 1 + eu) return null;
  return { t: t < 0 ? 0 : t > 1 ? 1 : t, u: u < 0 ? 0 : u > 1 ? 1 : u };
}
