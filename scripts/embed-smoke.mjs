// 내장 모드 점검: 빌드된 단독 HTML 을 다른 페이지의 iframe 안에 넣고(주소에 ?embed),
// 바깥 프로그램 노릇을 하는 시험용 페이지와 메시지를 주고받아 본다.
// 사용법: node scripts/embed-smoke.mjs
import { chromium } from 'playwright-core';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_PARAMS, applyHostDesign, clone, fitStations, registerDrawing } from '../src/engine/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const base = join(homedir(), '.cache', 'ms-playwright');
  if (!existsSync(base)) return undefined;
  const dirs = readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse();
  for (const d of dirs) {
    for (const rel of ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
      const p = join(base, d, rel);
      if (existsSync(p)) return p;
    }
  }
  return undefined;
}

const planner = pathToFileURL(join(root, 'dist', 'pv-cable-planner.html')).href;
const dir = mkdtempSync(join(tmpdir(), 'pvcp-embed-'));
const hostFile = join(dir, 'host.html');
writeFileSync(
  hostFile,
  `<!doctype html><meta charset="utf-8"><title>시험용 바깥 프로그램</title>
<body style="margin:0">
<iframe id="f" src="${planner}?embed=1" style="width:100%;height:900px;border:0"></iframe>
<script>
  window.msgs = [];
  window.addEventListener('message', (e) => { if (e.data && e.data.pvcp === 1) window.msgs.push(e.data); });
  window.send = (type, body) => document.getElementById('f').contentWindow.postMessage(Object.assign({ pvcp: 1, type }, body || {}), '*');
  window.last = (type) => { for (let i = window.msgs.length - 1; i >= 0; i--) if (window.msgs[i].type === type) return window.msgs[i]; return null; };
  window.count = (type) => window.msgs.filter((m) => m.type === type).length;
</script>`,
);

const DESIGN = { dcMWp: 60, moduleW: 640, moduleL: 2.382, moduleWd: 1.134, modulesPerString: 26, modulesPerTable: 52, inverterType: 'string', inverterKw: 300, dcAcRatio: 1, combinerStrings: 24, stationMva: 6.6 };

const browser = await chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'] });
const problems = [];
let failed = false;
const check = (ok, msg) => {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${msg}`);
  if (!ok) failed = true;
};

async function openHost() {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`[console] ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
  await page.goto(pathToFileURL(hostFile).href);
  await page.waitForFunction(() => window.count('ready') > 0, null, { timeout: 15000 });
  const frame = page.frames().find((f) => f !== page.mainFrame());
  return { ctx, page, frame };
}

try {
  // ── 1. 처음 여는 경우: 저장 상태 없이 설계 조건과 단가표만 준다 ──
  const a = await openHost();
  const ready = await a.page.evaluate(() => window.last('ready'));
  check(Array.isArray(ready.catalog) && ready.catalog.some((f) => f.id === 'lv-al' && f.sizes.includes(240)), '준비 알림에 케이블 계열·굵기 목록이 들어 있음');

  // 목록의 모든 굵기에 단가를 매긴 단가표(시험용: ㎟ 당 100원, 그중 절반이 금속분)
  const prices = { cu0: 20000, al0: 5000, label: '시험 단가', items: {} };
  for (const f of ready.catalog) for (const s of f.sizes) prices.items[`${f.id}|${s}`] = { p: 1000 + s * 100, cu: f.material === 'Cu' ? s * 50 : 0, al: f.material === 'Al' ? s * 50 : 0 };
  await a.page.evaluate(([design, pr]) => window.send('init', { state: null, design, prices: pr, theme: 'light', vars: { '--accent': '#1d55c4', '--on-accent': '#ffffff', '--r': '8px', '--bg': 'url(javascript:1)', 'color': 'red', '--x;y': '1px' } }), [DESIGN, prices]);
  await a.frame.waitForSelector('.kpi', { timeout: 20000 });
  await a.page.waitForFunction(() => window.count('result') > 0 && window.count('state') > 0, null, { timeout: 20000 });

  const ui = await a.frame.evaluate(() => ({
    names: window.__pv.state.scenarios.map((s) => s.params.name),
    dc: window.__pv.state.scenarios.map((s) => s.params.layout.dcMWp),
    stations: window.__pv.state.scenarios.map((s) => s.params.station.count),
    cu: window.__pv.state.scenarios[0].params.econ.cuPrice,
    topHidden: getComputedStyle(document.querySelector('.top')).display === 'none',
    theme: document.documentElement.dataset.theme,
    note: document.getElementById('host-note').textContent,
    noteShown: !document.getElementById('host-note').hidden,
    lockedDc: document.getElementById('f-layout-dcMWp').disabled,
    lockedKw: document.getElementById('f-inverter-ratedKw').disabled,
    lockedType: [...document.querySelectorAll('#f-inverter-type .seg-b')].every((b) => b.disabled),
    lockedCu: document.getElementById('f-econ-cuPrice').disabled,
    freeStations: !document.getElementById('f-station-count').disabled,
    freePitch: !document.getElementById('f-layout-rowPitch').disabled,
    stored: Object.keys(localStorage).filter((k) => k.startsWith('pv-cable-planner')),
  }));
  check(ui.names.length === 3 && ui.names.every((n) => n.startsWith('배선안 ') && !/33kV/.test(n)), `기본 배선안 3개가 만들어짐 (${ui.names[0]})`);
  check(ui.dc.every((v) => v === 60), '모든 안의 설비용량이 바깥 프로그램 값(60 MW)');
  check(ui.stations.every((v) => v === Math.ceil(60000 / 6600)), `수배전반 수가 스테이션 용량에서 잡힘 (${ui.stations[0]}대)`);
  check(ui.cu === 20000, '금속 단가가 단가표 기준값을 따름');
  check(ui.topHidden && ui.theme === 'light', '머리말을 숨기고, 바깥에서 정한 바탕(밝게)을 따름');
  check(ui.noteShown && /견적기의 설계 조건/.test(ui.note) && /시험 단가/.test(ui.note), '안내 줄에 설계 조건·단가 출처 표시');
  // 화면 정리: 안내는 입력 패널 안(머리에 한 줄, 맨 아래에 풀어서), 잠긴 값은 입력칸 없이 글자로, 배선도 카드는 첫 화면에 다 들어온다
  const look = await a.frame.evaluate(() => {
    const cs = (e) => getComputedStyle(e);
    const dc = document.getElementById('f-layout-dcMWp');
    const free = document.getElementById('f-station-count');
    const card = document.querySelector('.mapcard').getBoundingClientRect();
    const root = document.documentElement;
    return {
      hint: document.getElementById('host-hint').hidden ? '' : document.getElementById('host-hint').textContent,
      noteInPanel: !!document.querySelector('aside.params > #host-note') && !document.querySelector('#app > #host-note'),
      lockedBorder: cs(dc).borderTopColor,
      freeBorder: cs(free).borderTopColor,
      lockedSeg: [...document.querySelectorAll('#f-inverter-type .seg-b')].filter((b) => cs(b).display !== 'none').map((b) => b.textContent).join('|'),
      cardBottom: Math.round(card.bottom),
      cardTop: Math.round(card.top),
      frameH: window.innerHeight,
      mapH: Math.round(document.querySelector('.map').getBoundingClientRect().height),
      accent: root.style.getPropertyValue('--accent'),
      radius: root.style.getPropertyValue('--r'),
      bg: root.style.getPropertyValue('--bg'),
      other: root.style.getPropertyValue('color') + root.style.getPropertyValue('--x;y'),
      segOn: cs(document.querySelector('#f-inverter-placement .seg-b.on')).backgroundColor,
    };
  });
  check(/견적기에서 정합니다/.test(look.hint) && look.noteInPanel, '안내는 입력 패널 머리에 한 줄, 맨 아래에 풀어서 (배선도 위 띠 없음)');
  check(look.lockedBorder === 'rgba(0, 0, 0, 0)' && look.freeBorder !== 'rgba(0, 0, 0, 0)' && look.lockedSeg === '스트링 인버터', `잠긴 값은 입력칸 없이 글자로만 보임 (형식: ${look.lockedSeg})`);
  check(look.cardTop >= 0 && look.cardBottom <= look.frameH && look.mapH >= 500, `배선도 카드가 첫 화면에 다 들어옴 (틀 ${look.frameH}px, 카드 ${look.cardTop}~${look.cardBottom}px, 배선도 ${look.mapH}px)`);
  check(look.accent === '#1d55c4' && look.radius === '8px' && look.bg === '' && look.other === '' && look.segOn === 'rgb(29, 85, 196)', `바깥 프로그램이 준 색·모서리를 따르고, 꼴이 맞지 않는 값은 받지 않음 (고른 단추 ${look.segOn})`);
  // 색은 설계 조건 알림으로도 다시 줄 수 있다: 준 것만 남고(안 준 것은 지워짐), vars 를 아예 안 주면 그대로 둔다
  const rootVars = () => a.frame.evaluate(() => ['--accent', '--on-accent', '--r'].map((k) => document.documentElement.style.getPropertyValue(k)).join(','));
  await a.page.evaluate((design) => window.send('design', { design, vars: { '--accent': '#0a7a55' } }), DESIGN);
  await a.frame.waitForFunction(() => document.documentElement.style.getPropertyValue('--accent') === '#0a7a55', null, { timeout: 10000 });
  const vars1 = await rootVars();
  await a.page.evaluate((design) => window.send('design', { design }), DESIGN);
  await a.page.waitForTimeout(200);
  const vars2 = await rootVars();
  await a.page.evaluate((design) => window.send('design', { design, vars: { '--accent': '#1d55c4', '--on-accent': '#ffffff', '--r': '8px' } }), DESIGN);
  await a.frame.waitForFunction(() => document.documentElement.style.getPropertyValue('--r') === '8px', null, { timeout: 10000 });
  check(vars1 === '#0a7a55,,' && vars2 === vars1 && (await rootVars()) === '#1d55c4,#ffffff,8px', '색·모서리는 설계 조건 알림으로 다시 줄 수 있고, 안 준 것은 지워짐');
  check(ui.lockedDc && ui.lockedKw && ui.lockedType && ui.lockedCu, '바깥에서 정하는 입력(용량·인버터·금속 단가)은 잠김');
  check(ui.freeStations, '수배전반 수는 여기서 바꿀 수 있음');
  check(ui.freePitch, '지면피복률을 받지 않았으면 행 간격도 여기서 바꿀 수 있음');
  check(ui.stored.length === 0, '이 브라우저 저장소에는 저장하지 않음');

  const res = await a.page.evaluate(() => window.last('result'));
  const x = res.export;
  check(x && x.v === 1 && Math.abs(x.capacity.dcKwp - 60000) < 600, `결과 알림: 설비용량 ${x && (x.capacity.dcKwp / 1000).toFixed(1)} MW`);
  check(x.counts.stations === ui.stations[0] && x.counts.feeders > 0 && x.counts.inverters > 150, `결과 알림: 수배전반 ${x.counts.stations} · 피더 ${x.counts.feeders} · 인버터 ${x.counts.inverters}`);
  check(x.cables.length >= 3 && x.cables.every((c) => c.unitPrice === 1000 + c.size * 100), '결과의 케이블 단가가 단가표 값');
  check(x.priced.by === 'host' && x.trench.totalM > 1000, '결과에 단가 출처와 트렌치 길이');
  check(res.id === (await a.frame.evaluate(() => window.__pv.state.activeId)), '결과가 지금 보고 있는 안의 것');

  // 케이블 DB 에 견적기 단가 표시
  await a.frame.click('#tabs button:has-text("케이블 DB")');
  await a.frame.waitForSelector('table.db');
  check((await a.frame.locator('table.db .tag', { hasText: '견적기' }).count()) > 10, '케이블 DB 에 바깥 단가 표시');

  // 여기서 바꾼 것(수배전반 수)은 상태·결과 알림으로 나간다
  const before = await a.page.evaluate(() => [window.count('state'), window.count('result')]);
  await a.frame.fill('#f-station-count', '12');
  await a.page.waitForFunction(([s, r]) => window.count('state') > s && window.count('result') > r, before, { timeout: 15000 });
  const res2 = await a.page.evaluate(() => window.last('result'));
  check(res2.export.counts.stations === 12, '수배전반 수를 바꾸면 새 결과가 나감');
  await a.frame.click('#scn-acts .scn-act:has-text("복제")');
  await a.frame.waitForFunction(() => window.__pv.state.scenarios.length === 4);
  await a.page.waitForTimeout(700);
  const saved = await a.page.evaluate(() => window.last('state').state);
  check(saved.scenarios.length === 4 && saved.scenarios[3].params.station.count === 12, '복제한 안까지 상태 알림에 들어 있음');

  // 설계 조건이 바뀌면(바깥에서 용량을 80 MW 로) 모든 안이 따라간다
  const nRes = await a.page.evaluate(() => window.count('result'));
  await a.page.evaluate((design) => window.send('design', { design }), { ...DESIGN, dcMWp: 80 });
  await a.page.waitForFunction((n) => window.count('result') > n, nRes, { timeout: 20000 });
  const res3 = await a.page.evaluate(() => window.last('result'));
  check(Math.abs(res3.export.capacity.dcKwp - 80000) < 800, `설계 조건 변경이 반영됨 (${(res3.export.capacity.dcKwp / 1000).toFixed(1)} MW)`);
  check(res3.export.counts.stations === 12, '설계 조건이 바뀌어도 여기서 정한 수배전반 수는 유지');
  check((await a.frame.evaluate(() => window.__pv.state.scenarios.every((s) => s.params.layout.dcMWp === 80))) === true, '모든 안에 반영');
  // 지면피복률과 인버터 대수를 받으면 행 간격과 대수가 그 값을 따른다
  const nRes1 = await a.page.evaluate(() => window.count('result'));
  await a.page.evaluate((design) => window.send('design', { design }), { ...DESIGN, dcMWp: 80, gcr: 0.4, inverters: 266 });
  await a.page.waitForFunction((n) => window.count('result') > n, nRes1, { timeout: 20000 });
  const resG = await a.page.evaluate(() => window.last('result'));
  check(Math.abs(resG.export.site.rowPitch - 11.96) < 0.01 && Math.abs(resG.export.site.gcr - 0.4) < 0.001, `지면피복률 0.40 → 행 간격 ${resG.export.site.rowPitch} m`);
  check(resG.export.site.areaM2 > res3.export.capacity.areaHa * 1e4 * 1.2, `부지가 넓어짐 (${(resG.export.site.areaM2 / 1e4).toFixed(1)} ha ← ${res3.export.capacity.areaHa.toFixed(1)} ha)`);
  check(resG.export.counts.inverters === 266, `인버터 대수가 받은 값 그대로 (${resG.export.counts.inverters}대 ← ${res3.export.counts.inverters}대)`);
  const lockG = await a.frame.evaluate(() => ({ pitch: document.getElementById('f-layout-rowPitch').disabled, title: document.getElementById('f-layout-rowPitch').closest('.f').title || document.getElementById('f-layout-rowPitch').title, note: document.getElementById('host-note').textContent }));
  check(lockG.pitch && /지면피복률/.test(lockG.title) && /지면피복률 0\.4/.test(lockG.note), '행 간격이 잠기고 까닭을 알려 줌');

  // 모듈 경사각을 받으면 그 각도를 쓰고 입력을 잠근다(행 간격은 지면피복률이 정하므로 그대로)
  const tiltFree = await a.frame.evaluate(() => ({ locked: document.getElementById('f-layout-tilt').disabled, tilt: window.__pv.state.scenarios[0].params.layout.tilt }));
  const nResT = await a.page.evaluate(() => window.count('result'));
  await a.page.evaluate((design) => window.send('design', { design }), { ...DESIGN, dcMWp: 80, gcr: 0.4, inverters: 266, tilt: 30 });
  await a.page.waitForFunction((n) => window.count('result') > n, nResT, { timeout: 20000 });
  const resT = await a.page.evaluate(() => window.last('result'));
  const tiltNow = await a.frame.evaluate(() => ({ locked: document.getElementById('f-layout-tilt').disabled, title: document.getElementById('f-layout-tilt').closest('.f').title, all: window.__pv.state.scenarios.every((sc) => sc.params.layout.tilt === 30) }));
  check(!tiltFree.locked && tiltFree.tilt === 20 && tiltNow.locked && /경사각/.test(tiltNow.title) && tiltNow.all, '모듈 경사각을 받으면 모든 안이 그 각도(30°)를 쓰고 입력이 잠김');
  check(Math.abs(resT.export.site.rowPitch - 11.96) < 0.01 && resT.export.counts.inverters === 266, '경사각이 바뀌어도 행 간격과 인버터 대수는 그대로');

  // 단위 발전소로 나눈 단지: 발전소 수를 받으면 수배전반 수가 그 수로 잠기고 수배전반마다 인버터 대수가 같다
  const nResP = await a.page.evaluate(() => window.count('result'));
  await a.page.evaluate((design) => window.send('design', { design }), { ...DESIGN, dcMWp: 80, gcr: 0.4, inverters: 80 * 3, tilt: 30, stationMva: 1, plants: 80 });
  await a.page.waitForFunction((n) => window.count('result') > n && window.last('result').export.counts.stations === 80, nResP, { timeout: 30000 });
  const resP = await a.page.evaluate(() => window.last('result'));
  const lockP = await a.frame.evaluate(() => ({ count: document.getElementById('f-station-count').disabled, tol: document.getElementById('f-station-balanceTol').disabled, title: document.getElementById('f-station-count').closest('.f-with-range').title, all: window.__pv.state.scenarios.every((sc) => sc.params.station.count === 80 && sc.params.station.plants === 80) }));
  check(resP.export.counts.stations === 80 && resP.export.counts.inverters === 240 && resP.export.station.devMin === 3 && resP.export.station.devMax === 3 && resP.export.station.kwMax === 900, `발전소 80개: 수배전반 80대, 수배전반마다 인버터 3대 (${resP.export.station.kwMax} kW)`);
  check(lockP.count && lockP.tol && /단위 발전소/.test(lockP.title) && lockP.all, `수배전반 수와 편차 허용이 잠기고 모든 안에 적용 ${lockP.count && lockP.tol && lockP.all && /단위 발전소/.test(lockP.title) ? '' : JSON.stringify(lockP)}`);
  check(resP.export.site.perimM > 1000 && resP.export.site.roadGridM > 1000, `도로·둘레 길이를 함께 내보냄 (둘레 ${(resP.export.site.perimM / 1000).toFixed(2)} km, 도로 ${(resP.export.site.roadGridM / 1000).toFixed(2)} km)`);
  // 나눈 단지는 땅을 필지(경지정리 구획)로 나눠 필지 하나에 발전소 하나씩 놓는다
  const sx = resP.export.site;
  check(sx.parcels === 80 && sx.parcelsSkipped === 0 && sx.parcelW > 80 && sx.parcelW < 130 && sx.parcelH > 60 && sx.parcelH <= 156 && sx.parcelTables === 30, `필지 80개에 발전소 하나씩 (필지 ${sx.parcelW.toFixed(0)} × ${sx.parcelH.toFixed(0)} m, 구조물 ${sx.parcelTables}개)`);
  check(Math.abs(sx.areaM2 - 80 * sx.parcelW * sx.parcelH) < 1 && sx.fenceM > sx.perimM && sx.bundM > 0 && sx.drainM > 0 && sx.roadWidth === 8 && sx.bundWidth === 1 && sx.drainWidth === 4 && sx.parcelMargin === 3, `부지면적은 필지 면적의 합(${(sx.areaM2 / 1e4).toFixed(1)} ha), 울타리 ${(sx.fenceM / 1000).toFixed(1)} km · 둑 ${(sx.bundM / 1000).toFixed(1)} km · 배수로 ${(sx.drainM / 1000).toFixed(1)} km`);
  const pui = await a.frame.evaluate(() => ({
    chip: [...document.querySelectorAll('.chip')].some((b) => b.textContent === '필지·둑'),
    pick: !!document.getElementById('parcel-edit') && !document.getElementById('site-edit'),
    legend: document.querySelector('.tb-legend').textContent,
    shown: ['f-layout-parcelMargin', 'f-layout-bundWidth', 'f-layout-farmRoadWidth', 'f-layout-drainWidth'].every((id) => !document.getElementById(id).closest('.f').hidden),
    hidden: document.getElementById('f-layout-tablesPerBand').closest('.f').hidden && document.getElementById('f-layout-roadWidth').closest('.f').hidden,
    readout: [...document.querySelectorAll('#sec-site .f-readout')].map((e) => e.textContent).join(' | '),
  }));
  check(pui.chip && pui.pick && /둑 1\.0 m/.test(pui.legend) && /농로 8\.0 m/.test(pui.legend) && /배수로 4\.0 m/.test(pui.legend), '배선도에 필지·둑 표시 단추와 필지 빼기 단추, 범례(둑·농로·배수로)가 나옴');
  check(pui.shown && pui.hidden && /이웃 필지 구조물과의 거리: 둑 쪽 7\.0 m, 농로 쪽 \d+\.\d m, 배수로 쪽 \d+\.\d m \(남북으로는 행 사이 띄움 \d+\.\d m 포함\)/.test(pui.readout), '필지 입력(경계 이격·둑·농로·배수로 폭)이 나오고 격자 도로 입력은 숨음');
  // 빠진 필지: 배선도에서 필지를 누르면 그 자리가 비고 발전소 수는 그대로, 모든 안에 함께 적용된다
  const cellPoint = (k, j) =>
    a.frame.evaluate(([k, j]) => {
      const r = window.__pv.result;
      const m = window.__pv.map;
      const c = [...r.site.parcels, ...r.site.skipped, ...r.site.empties].find((q) => q.k === k && q.j === j);
      const b = m.canvas.getBoundingClientRect();
      return { x: b.left + m.ox + ((c.x0 + c.x1) / 2) * m.scale, y: b.top + m.oy - ((c.y0 + c.y1) / 2) * m.scale };
    }, [k, j]);
  const clickCell = async (k, j, skipped) => {
    const pt = await cellPoint(k, j);
    await a.page.mouse.click(pt.x, pt.y);
    await a.page.waitForFunction((n) => window.last('result').export.site.parcelsSkipped === n, skipped, { timeout: 30000 });
  };
  await a.frame.locator('#parcel-edit').scrollIntoViewIfNeeded();
  await a.frame.click('#parcel-edit');
  await clickCell(2, 1, 1);
  await clickCell(3, 2, 2);
  const resK = await a.page.evaluate(() => window.last('result'));
  const skipK = await a.frame.evaluate(() => ({
    all: window.__pv.state.scenarios.every((sc) => JSON.stringify(sc.params.layout.parcelSkip) === '[[2,1],[3,2]]' && sc.params.layout.parcelCols > 0),
    gone: window.__pv.result.site.skipped.map((c) => `${c.k},${c.j}`).join(' '),
    onGone: window.__pv.result.site.parcels.some((c) => (c.k === 2 && c.j === 1) || (c.k === 3 && c.j === 2)),
    legend: document.querySelector('.tb-legend').textContent,
    text: document.querySelector('#sec-site .hole-row:not([hidden])').textContent,
  }));
  check(resK.export.site.parcelsSkipped === 2 && resK.export.site.parcels === 80 && resK.export.counts.stations === 80 && resK.export.counts.inverters === 240 && resK.export.counts.strings === resP.export.counts.strings, `필지 두 곳을 빼도 발전소 80개·인버터 240대·스트링 수는 그대로`);
  check(skipK.all && skipK.gone === '2,1 3,2' && !skipK.onGone && /빠진 필지 2/.test(skipK.legend) && /빠진 필지 2곳/.test(skipK.text), `빠진 필지는 모든 안에 함께 적용되고 화면에 표시됨 ${skipK.all ? '' : JSON.stringify(skipK)}`);
  check(Math.abs(resK.export.site.areaM2 - sx.areaM2) < 1 && resK.export.site.fenceM > sx.fenceM, '빠진 필지가 있어도 부지면적(필지 면적의 합)은 그대로, 울타리는 조금 늚');
  // 저장은 조금 모아서 보내므로 잠깐 기다린다
  const savedK = await a.page
    .waitForFunction(() => window.last('state') && window.last('state').state.scenarios.every((sc) => JSON.stringify(sc.params.layout.parcelSkip) === '[[2,1],[3,2]]'), null, { timeout: 10000 })
    .then(() => true, () => false);
  check(savedK, '빠진 필지가 저장 상태에 들어 있음(모든 안)');
  await clickCell(2, 1, 1); // 다시 누르면 되살아난다
  await a.frame.click('#parcel-clear');
  await a.page.waitForFunction(() => window.last('result').export.site.parcelsSkipped === 0, null, { timeout: 30000 });
  const backK = await a.frame.evaluate(() => window.__pv.state.scenarios.every((sc) => sc.params.layout.parcelSkip.length === 0));
  check(backK && (await a.page.evaluate(() => window.last('result'))).export.site.parcels === 80, '다시 누르면 되살아나고, 모두 되살리기로 한꺼번에 되돌림');
  await a.frame.click('#parcel-edit');

  // 다시 한 발전소로: 잠금이 풀리고, 수배전반 수는 스테이션 용량에서 다시 잡힌다
  const nResQ = await a.page.evaluate(() => window.count('result'));
  await a.page.evaluate((design) => window.send('design', { design }), { ...DESIGN, dcMWp: 80, gcr: 0.4, inverters: 266, tilt: 30, plants: 0 });
  await a.page.waitForFunction((n) => window.count('result') > n && window.last('result').export.counts.stations < 80, nResQ, { timeout: 30000 });
  const resQ = await a.page.evaluate(() => window.last('result'));
  check(resQ.export.counts.stations === Math.ceil(80000 / 6600) && resQ.export.counts.inverters === 266 && (await a.frame.evaluate(() => !document.getElementById('f-station-count').disabled)), `한 발전소로 돌아가면 수배전반 ${resQ.export.counts.stations}대로 다시 잡히고 잠금이 풀림`);
  check(resQ.export.site.parcels === 0 && resQ.export.site.fenceM === 0 && (await a.frame.evaluate(() => !!document.getElementById('site-edit') && !document.getElementById('parcel-edit') && document.getElementById('f-layout-parcelMargin').closest('.f').hidden && !document.getElementById('f-layout-tablesPerBand').closest('.f').hidden)), '한 발전소로 돌아가면 필지 배치와 필지 입력이 사라지고 부지 편집이 돌아옴');
  await a.frame.fill('#f-station-count', '12');
  await a.page.waitForFunction(() => window.last('result').export.counts.stations === 12, null, { timeout: 20000 });

  // 케이블 여장률을 받으면 모든 안이 그 값을 쓰고 입력이 잠긴다
  const kmBefore = (await a.page.evaluate(() => window.last('result'))).export.cables.reduce((t, c) => t + c.conductorM, 0);
  const nResS = await a.page.evaluate(() => window.count('result'));
  await a.page.evaluate((design) => window.send('design', { design }), { ...DESIGN, dcMWp: 80, gcr: 0.4, inverters: 266, tilt: 30, plants: 0, slack: 1.2 });
  await a.page.waitForFunction((n) => window.count('result') > n, nResS, { timeout: 20000 });
  const resS = await a.page.evaluate(() => window.last('result'));
  const lockS = await a.frame.evaluate(() => ({ locked: document.getElementById('f-cables-slack').disabled, all: window.__pv.state.scenarios.every((sc) => sc.params.cables.slack === 1.2), stations: window.__pv.state.scenarios.find((sc) => sc.id === window.__pv.state.activeId).params.station.count }));
  const kmAfter = resS.export.cables.reduce((t, c) => t + c.conductorM, 0);
  check(lockS.locked && lockS.all && kmAfter > kmBefore * 1.08 && lockS.stations === 12, `케이블 여장률 20%: 모든 안에 적용되고 케이블이 늘어남 (${(kmBefore / 1000).toFixed(0)} → ${(kmAfter / 1000).toFixed(0)} km), 수배전반 수는 그대로`);

  // 고른 모듈·인버터의 전기 사양을 받으면 모든 안이 그 값을 쓰고 그 입력이 잠긴다(Vmp 만 주면 Imp 는 출력에서 정해지므로 함께 잠긴다). 다시 안 주면 잠금이 풀리고 어림값으로 돌아간다
  const elecFree = await a.frame.evaluate(() => ['f-module-vmp', 'f-module-imp', 'f-module-isc', 'f-inverter-maxKva', 'f-inverter-acVoltage'].map((id) => document.getElementById(id).disabled));
  const nResE = await a.page.evaluate(() => window.count('result'));
  const DESIGN_S = { ...DESIGN, dcMWp: 80, gcr: 0.4, inverters: 266, tilt: 30, plants: 0, slack: 1.2 };
  const DESIGN_E = { ...DESIGN_S, moduleVmp: 41.2, moduleIsc: 16.45, inverterMaxKva: 330, inverterAcV: 690 };
  const specWas = await a.frame.evaluate(() => window.__pv.state.scenarios.map((sc) => JSON.stringify([sc.params.module, sc.params.inverter.maxKva, sc.params.inverter.acVoltage])));
  await a.page.evaluate((design) => window.send('design', { design }), DESIGN_E);
  await a.page.waitForFunction((n) => window.count('result') > n, nResE, { timeout: 20000 });
  const lockE = await a.frame.evaluate(() => ({
    locked: ['f-module-vmp', 'f-module-imp', 'f-module-isc', 'f-inverter-maxKva', 'f-inverter-acVoltage'].map((id) => document.getElementById(id).disabled),
    title: document.getElementById('f-module-isc').closest('.f').title + ' / ' + document.getElementById('f-inverter-maxKva').closest('.f').title,
    all: window.__pv.state.scenarios.every((sc) => sc.params.module.vmp === 41.2 && sc.params.module.imp === 15.53 && sc.params.module.isc === 16.45 && sc.params.inverter.maxKva === 330 && sc.params.inverter.acVoltage === 690),
    shown: document.getElementById('f-module-isc').value,
  }));
  check(elecFree.every((x) => !x) && lockE.locked.join() === 'true,true,true,true,true' && /모듈/.test(lockE.title) && /인버터/.test(lockE.title) && lockE.all && Number(lockE.shown) === 16.45, `모듈·인버터 전기 사양을 받으면 모든 안에 적용되고 그 입력이 잠김 · Vmp 만 주면 Imp 는 출력에서 정해짐 (${lockE.locked.join()})`);
  // 열어 둔 채 Vmp 만 고친 화면의 물량은, 같은 조건으로 새로 연 화면의 물량과 같다(기억해 둔 배치에서 옛 전압을 꺼내 쓰지 않는다)
  const DESIGN_V = { ...DESIGN_E, moduleVmp: 33 };
  const nResV = await a.page.evaluate(() => window.count('result'));
  const dcOf = (x) => JSON.stringify(x.cables.filter((c) => c.cat === 'dcString').map((c) => [c.size, Math.round(c.conductorM)]));
  const dcWas = dcOf(await a.page.evaluate(() => window.last('result').export));
  await a.page.evaluate((design) => window.send('design', { design }), DESIGN_V);
  await a.page.waitForFunction((n) => window.count('result') > n && window.last('state').state.scenarios.every((sc) => sc.params.module.vmp === 33), nResV, { timeout: 20000 });
  const edited = await a.page.evaluate(() => ({ x: window.last('result').export, state: window.last('state').state }));
  const v2 = await openHost();
  await v2.page.evaluate(([state, design, pr]) => window.send('init', { state, design, prices: pr, theme: 'light' }), [edited.state, DESIGN_V, prices]);
  await v2.page.waitForFunction(() => window.count('result') > 0, null, { timeout: 20000 });
  const reopened = await v2.page.evaluate(() => window.last('result').export);
  await v2.ctx.close();
  check(JSON.stringify(reopened) === JSON.stringify(edited.x) && dcOf(edited.x) !== dcWas, `Vmp 만 고쳐도 DC 스트링 케이블을 바로 다시 고르고, 새로 연 화면과 물량이 같음 (${dcWas} → ${dcOf(edited.x)})`);
  await a.page.evaluate((design) => window.send('design', { design }), DESIGN_S);
  await a.frame.waitForFunction(() => !document.getElementById('f-module-isc').disabled, null, { timeout: 20000 });
  const freeE = await a.frame.evaluate(() => ({ locked: ['f-module-vmp', 'f-module-isc', 'f-inverter-maxKva', 'f-inverter-acVoltage'].some((id) => document.getElementById(id).disabled), spec: window.__pv.state.scenarios.map((sc) => JSON.stringify([sc.params.module, sc.params.inverter.maxKva, sc.params.inverter.acVoltage])) }));
  check(!freeE.locked && freeE.spec.join() === specWas.join(), '전기 사양을 다시 안 주면 잠금이 풀리고 어림값으로 돌아감');

  // 지금 보고 있지 않은 안의 물량도 달라고 할 수 있다
  const other = await a.frame.evaluate(() => {
    const st = window.__pv.state;
    const sc = st.scenarios.find((q) => q.id !== st.activeId);
    return { id: sc.id, name: sc.params.name, active: st.activeId };
  });
  await a.page.evaluate((id) => window.send('eval', { id, ref: 'k1' }), other.id);
  await a.page.waitForFunction(() => window.count('evaluated') > 0, null, { timeout: 20000 });
  const ev = await a.page.evaluate(() => window.last('evaluated'));
  check(ev.id === other.id && ev.ref === 'k1' && ev.export && ev.export.v === 1 && ev.export.name === other.name && ev.export.counts.inverters === 266, `다른 안(${other.name})의 물량을 받아 옴`);
  check((await a.frame.evaluate(() => window.__pv.state.activeId)) === other.active, '보고 있던 안은 그대로');
  await a.page.evaluate(() => window.send('eval', { id: 'no-such-plan' }));
  await a.page.waitForFunction(() => window.count('evaluated') > 1, null, { timeout: 20000 });
  const ev2 = await a.page.evaluate(() => window.last('evaluated'));
  check(ev2.export === null && ev2.id === '' && ev2.ask === 'no-such-plan' && ev2.ref === null, '없는 안을 물으면 빈 답');
  await a.page.evaluate((name) => window.send('eval', { id: 'gone', name }), other.name);
  await a.page.waitForFunction(() => window.count('evaluated') > 2, null, { timeout: 20000 });
  const ev3 = await a.page.evaluate(() => window.last('evaluated'));
  check(ev3.id === other.id && ev3.export && ev3.export.name === other.name, '번호를 모르면 이름으로 찾음');

  // 단가표를 떼면 추정식으로 돌아간다
  const nRes2 = await a.page.evaluate(() => window.count('result'));
  await a.page.evaluate((design) => window.send('design', { design, prices: null }), { ...DESIGN, dcMWp: 80 });
  await a.page.waitForFunction((n) => window.count('result') > n, nRes2, { timeout: 20000 });
  const res4 = await a.page.evaluate(() => window.last('result'));
  check(res4.export.priced.by === 'model' && (await a.frame.evaluate(() => !document.getElementById('f-econ-cuPrice').disabled)), '단가표를 떼면 추정식으로 돌아가고 금속 단가 잠금이 풀림');
  await a.page.waitForTimeout(700);
  const keep = await a.page.evaluate(() => window.last('state').state);
  await a.ctx.close();

  // ── 2. 다시 여는 경우: 저장해 둔 상태를 돌려준다 ──
  const b = await openHost();
  await b.page.evaluate(([state, design]) => window.send('init', { state, design, prices: null }), [keep, { ...DESIGN, dcMWp: 80 }]);
  await b.frame.waitForSelector('.kpi', { timeout: 20000 });
  const back = await b.frame.evaluate(() => ({ n: window.__pv.state.scenarios.length, active: window.__pv.state.activeId, name: window.__pv.state.scenarios[3].params.name, st: window.__pv.state.scenarios[3].params.station.count, tab: window.__pv.state.tab }));
  check(back.n === 4 && back.active === keep.activeId && back.st === 12, `저장 상태가 되살아남 (${back.name}, 수배전반 ${back.st}대)`);
  check(back.tab === 'cables', '보던 탭도 되살아남');
  await b.ctx.close();

  // ── 2-b. 33kV 내부망이 있던 때 저장해 둔 상태: 33kV 배선안은 빠지고 나머지는 22.9kV 로 계산된다 ──
  const b2 = await openHost();
  const old = JSON.parse(JSON.stringify(keep));
  old.seedRev = 2;
  const d33 = JSON.parse(JSON.stringify(old.scenarios[0]));
  Object.assign(d33, { id: 'd33' });
  Object.assign(d33.params, { name: '배선안 D · 33kV 내부망' });
  Object.assign(d33.params.mv, { voltageKv: 33, feederMaxMva: 21.6 });
  Object.assign(d33.params.cables.mv, { family: 'mv33-cu', size: 300, minSize: 50 });
  d33.params.econ.equip33Pct = 15;
  old.scenarios.push(d33);
  old.activeId = 'd33';
  old.opt = { ...(old.opt || {}), sel: { ...((old.opt || {}).sel || {}), voltage: [22.9, 33] } };
  await b2.page.evaluate(([state, design]) => window.send('init', { state, design, prices: null }), [old, { ...DESIGN, dcMWp: 80 }]);
  await b2.frame.waitForSelector('.kpi', { timeout: 20000 });
  await b2.page.waitForFunction(() => window.count('result') > 0, null, { timeout: 20000 });
  const m = await b2.frame.evaluate(() => ({ names: window.__pv.state.scenarios.map((sc) => sc.params.name), active: window.__pv.state.activeId, first: window.__pv.state.scenarios[0].id, kv: window.__pv.state.scenarios.map((sc) => sc.params.mv.voltageKv), text: document.body.innerText }));
  const mx = (await b2.page.evaluate(() => window.last('result'))).export;
  check(m.names.length === 4 && !m.names.some((n) => /33kV/.test(n)) && m.active === m.first && m.kv.every((v) => v === 22.9), `예전 33kV 배선안은 빠지고 첫 배선안이 열림 (${m.names.join(' / ')})`);
  check(mx.mv.kv === 22.9 && !('equipPct' in mx.mv) && mx.cables.filter((c) => c.cat === 'mv').every((c) => /^mv-(cu|al)$/.test(c.family)) && !/33kV/.test(m.text), '내보내는 결과와 화면에 33kV 가 없음');
  await b2.ctx.close();

  // ── 3. 바깥 프로그램이 답하지 않는 경우: 기본 배선안으로 시작한다 ──
  const c = await openHost();
  await c.frame.waitForSelector('.kpi', { timeout: 20000 });
  const alone = await c.frame.evaluate(() => ({ n: window.__pv.state.scenarios.length, locked: document.getElementById('f-layout-dcMWp').disabled, note: document.getElementById('host-note').textContent, theme: document.documentElement.dataset.theme || '' }));
  check(alone.n === 3 && !alone.locked && /추정식/.test(alone.note) && alone.theme === '', '답이 없으면 기본 배선안으로 시작하고 입력을 잠그지 않음(바탕은 운영체제 설정)');
  await c.ctx.close();
  // ── 4. 도면에서 읽은 배치: 바깥 프로그램이 구조물 목록을 주면 그 자리 그대로 계산한다 ──
  // 시험용 배치: 구획 3개가 통로(2.2 m)를 두고 늘어서고 줄 끝이 줄마다 밀려 있다. 멀리 떨어진 작은 구역이 하나 더 있다
  const planOf = (key, rows) => {
    const t = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 2; k++) t.push(c * (80.4 + 2.2) + k * 40.4 + 0.3 * r * 8, r * 8, 40, 4.4, 72, 2);
    for (let r = 0; r < 6; r++) t.push(420, 30 + r * 8, 40, 4.4, 72, 2);
    // bg: 바탕에 깔 도면의 선(0.1 m 단위 차분) · tf: 원래 도면(90° 돌아간 mm 도면) 좌표로 되돌리는 값
    const bg = [[-200, -200, 5200, 0, 0, 2200, -5200, 0, 0, -2200], [2600, 400, 1400, 0, 0, 500]];
    return { v: 1, key, name: '시험 도면', rot: 90, mod: [1.1, 2.2], t, bg, tf: [3e6, 5e6, Math.PI / 2, 1000] };
  };
  const planA = planOf('dtestA001', 20);
  const planB = planOf('dtestB002', 14);
  const modsA = planA.t.filter((_, i) => i % 6 === 4).reduce((x, y) => x + y, 0);
  const DRAWN = { ...DESIGN, dcMWp: (modsA * 640) / 1e6, modulesPerString: 24, drawing: planA.key };
  const d = await openHost();
  await d.page.evaluate(([design, drawing]) => window.send('init', { state: null, design, prices: null, drawing }), [DRAWN, planA]);
  await d.frame.waitForSelector('.kpi', { timeout: 20000 });
  await d.page.waitForFunction(() => window.count('result') > 0 && window.count('state') > 0, null, { timeout: 20000 });
  const dx = (await d.page.evaluate(() => window.last('result'))).export;
  check(dx.site.mode === 'drawing' && dx.site.drawing && dx.site.drawing.key === planA.key && dx.site.drawing.tables === planA.t.length / 6 && dx.site.drawing.modules === modsA, `도면 배치로 계산됨 (구조물 ${dx.site.drawing ? dx.site.drawing.tables : '-'}개 · 모듈 ${dx.site.drawing ? dx.site.drawing.modules : '-'}장)`);
  check(Math.abs(dx.capacity.dcKwp - (modsA * 640) / 1000) < 1 && dx.site.drawing.zones === 2 && dx.site.drawing.spare === 0, `용량이 도면의 모듈 수에서 나옴 (${Math.round(dx.capacity.dcKwp)} kWp · 구역 ${dx.site.drawing.zones}곳)`);
  check(dx.site.roadGridM === 0 && dx.site.aisleM > 0 && dx.site.rowPitch === 8 && dx.site.areaM2 > dx.site.arrayM2 && dx.site.arrayM2 > 0, `길·줄 간격·면적이 도면에서 나옴 (폭 2.2 m 통로 ${Math.round(dx.site.aisleM)} m · 줄 간격 ${dx.site.rowPitch} m)`);
  const dui = await d.frame.evaluate(() => {
    const shown = (id) => {
      const e = document.getElementById(id);
      return !!e && !e.closest('[hidden]');
    };
    return {
      modes: window.__pv.state.scenarios.map((s) => s.params.site.mode),
      keys: window.__pv.state.scenarios.map((s) => s.params.site.drawing),
      readout: [...document.querySelectorAll('#sec-site .f-readout')].filter((e) => !e.closest('[hidden]')).map((e) => e.textContent).join(' | '),
      pitch: shown('f-layout-rowPitch'),
      band: shown('f-layout-tablesPerBand'),
      shape: shown('f-site-shape'),
      setback: !!document.getElementById('f-layout-setback'),
      edit: !!document.getElementById('site-edit'),
      note: document.getElementById('host-note').textContent,
      errors: document.querySelectorAll('.warnings .w-error, .warnings .error').length,
    };
  });
  check(dui.modes.every((m) => m === 'drawing') && dui.keys.every((k) => k === planA.key), '모든 배선안이 도면 배치를 씀');
  check(/도면 배치 \(시험 도면\)/.test(dui.readout) && /90° 돌려/.test(dui.readout) && /17° 어긋나/.test(dui.readout), `입력 패널에 도면 요약이 보임 (${dui.readout.slice(0, 60)}…)`);
  check(!dui.pitch && !dui.band && !dui.shape && dui.setback && !dui.edit, '도면에서 정해지는 입력(행 간격·도로 사이 구조물·부지 모양·부지 편집)은 숨김');
  check(/도면을 따릅니다/.test(dui.note), '안내 줄에 도면 배치 표시');
  // 도면에 그려진 선을 바탕에 깔고, 표시 단추로 끌 수 있다. DXF 는 원래 도면의 좌표로 나간다
  const planChip = () => d.frame.evaluate(() => {
    const b = [...document.querySelectorAll('.tool-group.layers button')].find((e) => /도면 선/.test(e.textContent));
    const c = document.querySelector('.map canvas');
    const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) sum += px[i] + px[i + 1] + px[i + 2];
    return { on: b ? b.getAttribute('aria-pressed') : null, sum };
  });
  const pl0 = await planChip();
  await d.frame.evaluate(() => [...document.querySelectorAll('.tool-group.layers button')].find((e) => /도면 선/.test(e.textContent)).click());
  await d.page.waitForTimeout(200);
  const pl1 = await planChip();
  await d.frame.evaluate(() => [...document.querySelectorAll('.tool-group.layers button')].find((e) => /도면 선/.test(e.textContent)).click());
  await d.page.waitForTimeout(200);
  const pl2 = await planChip();
  check(pl0.on === 'true' && pl1.on === 'false' && pl1.sum !== pl0.sum && pl2.on === 'true' && pl2.sum === pl0.sum, '도면에 그려진 선이 바탕에 깔리고, ‘도면 선’ 단추로 끄고 켤 수 있음');
  const dxfD = await d.frame.evaluate(() => window.__pvDxf(true));
  const xs = [...dxfD.matchAll(/\r\n10\r\n(-?[\d.]+)\r\n20\r\n(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  check(/PV_MV/.test(dxfD) && xs.length > 100 && xs.every(([x, y]) => x < 3.1e6 && x > 2.7e6 && y > 4.9e6 && y < 5.6e6), `DXF 가 원래 도면의 좌표로 나감 (점 ${xs.length}개)`);
  await d.frame.evaluate(() => document.getElementById('sec-site').removeAttribute('open'));
  await d.page.waitForTimeout(300);
  await d.page.screenshot({ path: join(root, 'dist', 'shots', '10-embed-drawing.png') });

  // 이름표만 바뀐 설계 조건: 아직 받지 못한 도면이면 달라고 하고, 받으면 그 배치로 바뀐다
  const nNeed = await d.page.evaluate(() => window.count('need'));
  await d.page.evaluate((design) => window.send('design', { design }), { ...DRAWN, drawing: planB.key });
  await d.page.waitForFunction((n) => window.count('need') > n, nNeed, { timeout: 20000 });
  const needD = await d.page.evaluate(() => window.last('need'));
  check(needD.what === 'drawing' && needD.key === planB.key, '받지 못한 도면은 바깥 프로그램에 달라고 함');
  const nRes5 = await d.page.evaluate(() => window.count('result'));
  await d.page.evaluate(([design, drawing]) => window.send('design', { design, drawing }), [{ ...DRAWN, drawing: planB.key }, planB]);
  await d.page.waitForFunction((n) => window.count('result') > n, nRes5, { timeout: 20000 });
  await d.page.waitForFunction((key) => { const m = window.last('result'); return m && m.export.site.drawing && m.export.site.drawing.key === key; }, planB.key, { timeout: 20000 });
  const dxB = (await d.page.evaluate(() => window.last('result'))).export;
  check(dxB.site.drawing.tables === planB.t.length / 6, `도면이 바뀌면 그 배치로 다시 계산됨 (구조물 ${dxB.site.drawing.tables}개)`);
  // 지금 보고 있지 않은 안도 도면 배치로 답한다
  const otherId = await d.frame.evaluate(() => window.__pv.state.scenarios[2].id);
  const nEvD = await d.page.evaluate(() => window.count('evaluated'));
  await d.page.evaluate((id) => window.send('eval', { id, ref: 'dwg' }), otherId);
  await d.page.waitForFunction((n) => window.count('evaluated') > n, nEvD, { timeout: 20000 });
  const evD = await d.page.evaluate(() => window.last('evaluated'));
  check(evD.ref === 'dwg' && evD.export && evD.export.site.mode === 'drawing' && evD.export.site.drawing.key === planB.key, '다른 배선안의 물량도 도면 배치로 계산해 줌');
  await d.page.waitForTimeout(700);
  const keepD = await d.page.evaluate(() => window.last('state').state);

  // 도면을 빼면 예전처럼 자동 배치로 돌아가고 입력이 다시 나온다
  const nRes6 = await d.page.evaluate(() => window.count('result'));
  await d.page.evaluate((design) => window.send('design', { design }), { ...DRAWN, drawing: '' });
  await d.page.waitForFunction((n) => { const m = window.last('result'); return window.count('result') > n && m.export.site.mode !== 'drawing'; }, nRes6, { timeout: 20000 });
  const offD = await d.frame.evaluate(() => ({ modes: window.__pv.state.scenarios.map((s) => s.params.site.mode), pitch: !document.getElementById('f-layout-rowPitch').closest('[hidden]'), edit: !!document.getElementById('site-edit') }));
  check(offD.modes.every((m) => m === 'auto') && offD.pitch && offD.edit, '도면을 빼면 자동 배치로 돌아가고 입력이 다시 보임');
  await d.ctx.close();

  // 다시 여는 경우: 저장해 둔 상태와 도면을 함께 주면 도면 배치 그대로 열린다
  const e2 = await openHost();
  await e2.page.evaluate(([state, design, drawing]) => window.send('init', { state, design, prices: null, drawing }), [keepD, { ...DRAWN, drawing: planB.key }, planB]);
  await e2.frame.waitForSelector('.kpi', { timeout: 20000 });
  await e2.page.waitForFunction(() => window.count('result') > 0, null, { timeout: 20000 });
  const againD = (await e2.page.evaluate(() => window.last('result'))).export;
  check(againD.site.mode === 'drawing' && againD.site.drawing.key === planB.key && (await e2.page.evaluate(() => window.count('need'))) === 0, '저장 상태와 도면을 함께 주면 도면 배치 그대로 열림');
  await e2.ctx.close();

  // ── 5. 떨어진 구역이 여럿인 도면: 수배전반을 구역에 맞춰 나누고, 대수는 안마다 총비용이 가장 낮은 대수로 시작한다 ──
  const apartT = [];
  for (const [x0, y0, rows, cols] of [[0, 0, 16, 5], [700, 0, 10, 4], [0, 600, 7, 3], [650, 560, 6, 2]]) {
    for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) apartT.push(x0 + k * 30.5, y0 + r * 9, 30, 4.5, 52, 2);
  }
  const planC = { v: 1, key: 'dtestC003', name: '떨어진 네 곳', t: apartT };
  const mwC = ((apartT.length / 6) * 52 * 640) / 1e6;
  const APART = { ...DESIGN, dcMWp: mwC, inverters: Math.floor((mwC * 1000) / 300), plants: 0, drawing: planC.key };
  const f5 = await openHost();
  await f5.page.evaluate((design) => window.send('init', { state: null, design, prices: null }), { ...DESIGN, drawing: '' });
  await f5.frame.waitForSelector('.kpi', { timeout: 20000 });
  const view5 = () => f5.frame.evaluate(() => {
    const box = document.getElementById('sec-station');
    const tol = document.getElementById('f-station-balanceTol');
    return {
      n: window.__pv.state.scenarios.map((q) => q.params.station.count),
      fit: window.__pv.state.scenarios.map((q) => (q.params.station.fit ? q.params.station.fit.n : null)),
      text: [...box.querySelectorAll('.f-readout')].filter((q) => !q.closest('[hidden]')).map((q) => q.textContent).join(' | '),
      tol: !!tol && !tol.closest('[hidden]'),
    };
  });
  const send5 = async (body, until) => {
    const n = await f5.page.evaluate(() => window.count('result'));
    await f5.page.evaluate((b) => window.send('design', b), body);
    await f5.page.waitForFunction((k) => window.count('result') > k, n, { timeout: 20000 });
    if (until) await f5.page.waitForFunction(until, null, { timeout: 20000 });
    return (await f5.page.evaluate(() => window.last('result'))).export;
  };
  const before5 = await view5();
  check(before5.n.every((n) => n === 10) && before5.tol && !/떨어진 구역/.test(before5.text), '도면을 넣기 전에는 스테이션 용량에서 잡은 10대이고 용량 편차 입력이 보임');
  registerDrawing(planC);
  const want = ['roadside', 'center', 'auto'].map((placement) => {
    const p = clone(DEFAULT_PARAMS);
    p.inverter.placement = placement;
    applyHostDesign(p, APART, { seedStations: true });
    return fitStations(p);
  });
  const dx5 = await send5({ design: APART, drawing: planC, refit: true });
  const got5 = await view5();
  check(got5.n.every((n, i) => n === want[i]) && got5.n[0] > 1 && dx5.counts.stations === got5.n[0] && dx5.station.apart === true && dx5.site.drawing.zones === 4, `도면을 넣으면 안마다 총비용이 가장 낮은 대수로 잡힘 (${got5.n.join(' · ')}대 · 구역 ${dx5.site.drawing.zones}곳)`);
  check(got5.text.includes(`떨어진 구역 4곳에 맞춰 나눔(크기가 서로 다름) · 도면을 넣을 때 총비용이 가장 낮던 대수 ${want[0]}대`) && !got5.tol, `입력 패널에 까닭이 한 줄로 보이고 용량 편차 입력은 숨김 (${got5.text.split(' | ').find((q) => /떨어진/.test(q))})`);
  await f5.frame.evaluate(() => document.getElementById('sec-site').removeAttribute('open'));
  await f5.page.waitForTimeout(300);
  await f5.page.screenshot({ path: join(root, 'dist', 'shots', '11-embed-apart.png') });
  // 손으로 고친 대수는 설계 조건이 조금 바뀌어도 그대로 두고, 도면을 다시 넣으면 새로 잡는다
  await f5.frame.fill('#f-station-count', '6');
  await f5.frame.press('#f-station-count', 'Enter');
  await f5.page.waitForFunction(() => window.last('result').export.counts.stations === 6, null, { timeout: 20000 });
  await send5({ design: { ...APART, slack: 1.1 } });
  const mine5 = await view5();
  check(mine5.n[0] === 6 && mine5.n[1] === want[1] && mine5.text.includes(`총비용이 가장 낮던 대수 ${want[0]}대`), '손으로 고친 대수는 그대로 두고, 가장 낮던 대수를 알려 줌');
  const keep5 = (await f5.page.waitForTimeout(700), await f5.page.evaluate(() => window.last('state').state));
  await send5({ design: { ...APART, slack: 1.1 }, refit: true });
  check((await view5()).n.every((n, i) => n === want[i]), '같은 도면을 다시 넣으면 대수를 새로 잡음');
  // 도면을 빼면 그 도면에 맞춰 잡기 전 대수(여기서는 도면의 용량과 스테이션 용량에서 잡은 대수)로 돌아간다
  const off5 = await send5({ design: { ...APART, drawing: '' } });
  const gone5 = await view5();
  check(off5.site.mode !== 'drawing' && !('apart' in off5.station) && gone5.n.every((n) => n === Math.ceil(mwC / 6.6)) && gone5.fit.every((n) => n === null) && gone5.tol, `도면을 빼면 맞춰 잡기 전의 ${Math.ceil(mwC / 6.6)}대로 돌아가고 입력이 다시 보임`);
  await f5.ctx.close();
  // 저장해 둔 상태로 다시 열면 고쳐 둔 대수 그대로이고, 이 규칙이 없던 때 저장한 상태면 용량에서 잡은 대수만 새로 잡는다
  const reopen = async (state) => {
    const q = await openHost();
    await q.page.evaluate(([st, design, drawing]) => window.send('init', { state: st, design, prices: null, drawing }), [state, APART, planC]);
    await q.frame.waitForSelector('.kpi', { timeout: 20000 });
    const n = await q.frame.evaluate(() => window.__pv.state.scenarios.map((z) => z.params.station.count));
    await q.ctx.close();
    return n;
  };
  const kept5 = await reopen(keep5);
  check(kept5[0] === 6 && kept5[1] === want[1], `다시 열어도 고쳐 둔 대수 그대로 (${kept5.join(' · ')}대)`);
  const old5 = JSON.parse(JSON.stringify(keep5));
  old5.scenarios.forEach((z, i) => {
    delete z.params.station.fit;
    z.params.station.count = i ? Math.ceil(mwC / 6.6) : 6;
  });
  const olds = await reopen(old5);
  check(olds[0] === 6 && olds[1] === want[1] && olds[2] === want[2], `예전에 저장한 안은 손대지 않은 대수만 새로 잡음 (${olds.join(' · ')}대)`);
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}

check(problems.length === 0, `콘솔 오류 없음${problems.length ? `: ${problems.slice(0, 3).join(' / ')}` : ''}`);
if (failed) {
  console.error('\n내장 모드 점검 실패');
  process.exit(1);
}
console.log('\n내장 모드 점검 통과');
