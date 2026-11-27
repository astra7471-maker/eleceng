// DOM 생성과 숫자 표기 도우미

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  applyProps(el, props);
  append(el, kids);
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function s(tag, props, ...kids) {
  const el = document.createElementNS(SVG_NS, tag);
  if (props) {
    for (const k of Object.keys(props)) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, kids);
  return el;
}

function applyProps(el, props) {
  if (!props) return;
  for (const k of Object.keys(props)) {
    const v = props[k];
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'selected' || k === 'open') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
}

function append(el, kids) {
  for (const k of kids) {
    if (k == null || k === false) continue;
    if (Array.isArray(k)) append(el, k);
    else el.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
}

export function clear(el) {
  el.replaceChildren();
  return el;
}

/** 내용을 비우고 새로 채운다. null·false 는 건너뛰고 배열은 펼친다(기본 append 는 그러지 않는다). */
export function put(el, ...kids) {
  el.replaceChildren();
  append(el, kids);
  return el;
}

/** 뒤에 덧붙인다(null·false 건너뜀, 배열 펼침). */
export function add(el, ...kids) {
  append(el, kids);
  return el;
}

const formatters = new Map();
/** 천 단위 구분 + 소수 d 자리 */
export function num(v, d = 0) {
  if (v == null || !Number.isFinite(Number(v))) return '–';
  let f = formatters.get(d);
  if (!f) {
    f = new Intl.NumberFormat('ko-KR', { minimumFractionDigits: d, maximumFractionDigits: d });
    formatters.set(d, f);
  }
  return f.format(v);
}

/** 크기에 맞춰 유효숫자 세 자리 안팎으로 */
export function auto(v) {
  if (v == null || !Number.isFinite(Number(v))) return '–';
  const a = Math.abs(v);
  return num(v, a >= 100 ? 0 : a >= 10 ? 1 : 2);
}

export const eok = (krw) => krw / 1e8;

/** 축 눈금에 쓸 깔끔한 간격 */
export function niceStep(max, target = 4) {
  if (!(max > 0)) return 1;
  const raw = max / target;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return step * mag;
}

export function debounce(fn, ms) {
  let t = 0;
  const wrapped = (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
  wrapped.flush = (...a) => {
    clearTimeout(t);
    fn(...a);
  };
  return wrapped;
}

/** CSS 변수 값 읽기(캔버스·SVG 색에 쓴다) */
export function cssVar(name, el = document.documentElement) {
  return getComputedStyle(el).getPropertyValue(name).trim();
}

/** 클립보드 복사. 막혀 있으면 false. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function csvCell(v) {
  const t = v == null ? '' : String(v);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

export function toCsv(rows) {
  return rows.map((r) => r.map(csvCell).join(',')).join('\n');
}
