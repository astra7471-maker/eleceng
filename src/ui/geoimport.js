// 부지 경계 불러오기: KML, GeoJSON, 좌표 목록(x y 또는 위도 경도)을 m 단위 다각형으로 바꾼다.
// KML·GeoJSON 다각형에 안쪽 경계(구멍)가 있으면 제외 구역으로 함께 가져온다.

import { isSimplePolygon, polygonArea } from '../engine/geometry.js';

/**
 * @returns {{ poly:number[][], holes:number[][][], info:string }}
 * @throws 읽을 수 없으면 사용자에게 보여 줄 문장을 담은 Error
 */
export function parseBoundary(text) {
  const t = String(text || '').trim();
  if (!t) throw new Error('내용이 비어 있습니다.');
  let rings;
  let source;
  if (t.startsWith('PK')) throw new Error('KMZ(압축) 파일은 읽지 못합니다. 구글 어스에서 KML 로 저장해 주세요.');
  if (t[0] === '{' || t[0] === '[') {
    rings = fromGeoJson(t);
    source = 'GeoJSON';
  } else if (/<coordinates[\s>]/i.test(t)) {
    rings = fromKml(t);
    source = 'KML';
  } else {
    rings = [fromLines(t)];
    source = '좌표 목록';
  }
  let outer = rings[0];
  if (!outer || outer.length < 3) throw new Error('꼭짓점이 세 개 이상 필요합니다.');

  // 위경도인지 판단: 값이 경도·위도 범위 안이고 전체 크기가 2도보다 작으면 위경도로 본다
  const xs = outer.map((p) => p[0]);
  const ys = outer.map((p) => p[1]);
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);
  let geographic = xs.every((v) => Math.abs(v) <= 180) && ys.every((v) => Math.abs(v) <= 180) && spanX < 2 && spanY < 2;
  if (geographic) {
    // "위도, 경도" 순서로 적은 목록이면 뒤집는다(국내 좌표는 경도가 90 보다 크다)
    const swap = ys.some((v) => Math.abs(v) > 90) && xs.every((v) => Math.abs(v) <= 90);
    const ll = rings.map((ring) => (swap ? ring.map((p) => [p[1], p[0]]) : ring));
    const lon0 = Math.min(...ll[0].map((p) => p[0]));
    const lat0 = Math.min(...ll[0].map((p) => p[1]));
    const latMid = (lat0 + Math.max(...ll[0].map((p) => p[1]))) / 2;
    const kx = 111320 * Math.cos((latMid * Math.PI) / 180);
    const ky = 110574;
    const proj = ll.map((ring) => ring.map((p) => [(p[0] - lon0) * kx, (p[1] - lat0) * ky]));
    // 변환 결과가 몇 m 밖에 안 되면 위경도가 아니라 원래 m 좌표였던 것이다
    const size = Math.max(...proj[0].map((p) => p[0]), ...proj[0].map((p) => p[1]));
    if (size < 5) geographic = false;
    else rings = proj;
  }

  const before = dedupe(rings[0]).length;
  rings = rings.map((ring) => {
    let pts = dedupe(ring);
    let tol = 2;
    while (pts.length > 120 && tol < 60) {
      pts = simplify(pts, tol);
      tol *= 1.6;
    }
    return pts;
  });
  outer = rings[0];
  if (outer.length < 3) throw new Error('서로 다른 꼭짓점이 세 개 이상 필요합니다.');
  const minX = Math.min(...outer.map((p) => p[0]));
  const minY = Math.min(...outer.map((p) => p[1]));
  const shift = (ring) => ring.map((p) => [Math.round((p[0] - minX) * 10) / 10, Math.round((p[1] - minY) * 10) / 10]);
  const poly = shift(outer);
  if (!isSimplePolygon(poly)) throw new Error('경계선이 서로 교차합니다. 꼭짓점 순서를 확인해 주세요.');
  const area = Math.abs(polygonArea(poly));
  if (area < 100) throw new Error('면적이 너무 작습니다. 단위(m 또는 위경도)를 확인해 주세요.');
  const holes = rings
    .slice(1)
    .map(shift)
    .filter((ring) => ring.length >= 3 && isSimplePolygon(ring) && Math.abs(polygonArea(ring)) >= 4);
  const notes = [source, geographic ? '위경도를 m 로 변환' : 'm 좌표', `꼭짓점 ${poly.length}개`];
  if (poly.length < before) notes.push(`(원본 ${before}개를 단순화)`);
  notes.push(`면적 ${(area / 1e4).toFixed(1)} ha`);
  if (holes.length) notes.push(`제외 구역 ${holes.length}곳`);
  return { poly, holes, info: notes.join(' · ') };
}

const toPts = (ring) => ring.map((p) => [Number(p[0]), Number(p[1])]).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));

/** @returns 고리 목록: [바깥 경계, 안쪽 경계...] */
function fromGeoJson(text) {
  let d;
  try {
    d = JSON.parse(text);
  } catch {
    throw new Error('GeoJSON 형식이 올바르지 않습니다.');
  }
  const rings = findRings(d);
  if (!rings) throw new Error('GeoJSON 에서 다각형(Polygon)을 찾지 못했습니다.');
  return rings.map(toPts);
}

/** 처음 만나는 다각형의 고리들 */
function findRings(d) {
  if (!d) return null;
  if (Array.isArray(d)) {
    if (d.length >= 3 && d.every((p) => Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number')) return [d];
    for (const x of d) {
      const r = findRings(x);
      if (r) return r;
    }
    return null;
  }
  if (d.type === 'FeatureCollection') return findRings(d.features);
  if (d.type === 'Feature') return findRings(d.geometry);
  if (d.type === 'GeometryCollection') return findRings(d.geometries);
  if (d.type === 'Polygon') return d.coordinates && d.coordinates.length ? d.coordinates : null;
  if (d.type === 'MultiPolygon') {
    // 가장 넓은 조각
    let best = null;
    let bestA = 0;
    for (const poly of d.coordinates || []) {
      const a = Math.abs(polygonArea(poly[0] || []));
      if (a > bestA) {
        bestA = a;
        best = poly;
      }
    }
    return best;
  }
  if (d.type === 'LineString') return [d.coordinates];
  return null;
}

function fromKml(text) {
  const coords = (body) => {
    const pts = [];
    for (const tok of body.trim().split(/\s+/)) {
      const [lon, lat] = tok.split(',').map(Number);
      if (Number.isFinite(lon) && Number.isFinite(lat)) pts.push([lon, lat]);
    }
    return pts;
  };
  // 첫 Polygon 의 바깥 경계와 안쪽 경계들. Polygon 이 없으면 처음 나오는 coordinates.
  const polygon = /<Polygon[\s>][\s\S]*?<\/Polygon>/i.exec(text);
  if (polygon) {
    const outer = /<outerBoundaryIs[\s\S]*?<coordinates[^>]*>([\s\S]*?)<\/coordinates>/i.exec(polygon[0]);
    if (outer) {
      const rings = [coords(outer[1])];
      const re = /<innerBoundaryIs[\s\S]*?<coordinates[^>]*>([\s\S]*?)<\/coordinates>/gi;
      let m;
      while ((m = re.exec(polygon[0]))) rings.push(coords(m[1]));
      return rings;
    }
  }
  const any = /<coordinates[^>]*>([\s\S]*?)<\/coordinates>/i.exec(text);
  if (!any) throw new Error('KML 에서 좌표를 찾지 못했습니다.');
  return [coords(any[1])];
}

function fromLines(text) {
  const pts = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(-?\d+(?:\.\d+)?)[\s,;]+(-?\d+(?:\.\d+)?)(?:[\s,;]+-?\d+(?:\.\d+)?)?$/);
    if (!m) throw new Error(`읽을 수 없는 줄이 있습니다: “${line.slice(0, 30)}”. 한 줄에 x, y 두 숫자를 적어 주세요.`);
    pts.push([Number(m[1]), Number(m[2])]);
  }
  return pts;
}

function dedupe(pts) {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.05) out.push(p);
  }
  if (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 0.05) out.pop();
  return out;
}

/** Douglas–Peucker 단순화 (닫힌 다각형) */
function simplify(pts, tol) {
  if (pts.length <= 4) return pts;
  // 가장 먼 두 점을 기준으로 둘로 나눠 각각 단순화한다
  let far = 0;
  let fd = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
    if (d > fd) {
      fd = d;
      far = i;
    }
  }
  const a = dp(pts.slice(0, far + 1), tol);
  const b = dp(pts.slice(far).concat([pts[0]]), tol);
  return a.slice(0, -1).concat(b.slice(0, -1));
}

function dp(pts, tol) {
  if (pts.length <= 2) return pts;
  const [ax, ay] = pts[0];
  const [bx, by] = pts[pts.length - 1];
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy) || 1;
  let worst = -1;
  let wd = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / len;
    if (d > wd) {
      wd = d;
      worst = i;
    }
  }
  if (wd <= tol) return [pts[0], pts[pts.length - 1]];
  const left = dp(pts.slice(0, worst + 1), tol);
  const right = dp(pts.slice(worst), tol);
  return left.slice(0, -1).concat(right);
}
