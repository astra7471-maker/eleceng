// 내장 모드 점검: 빌드된 단독 HTML 을 다른 페이지의 iframe 안에 넣고(주소에 ?embed),
// 바깥 프로그램 노릇을 하는 시험용 페이지와 메시지를 주고받아 본다.
// 사용법: node scripts/embed-smoke.mjs
import { chromium } from 'playwright-core';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
  await a.page.evaluate(([design, pr]) => window.send('init', { state: null, design, prices: pr, theme: 'light' }), [DESIGN, prices]);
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
  check(ui.names.length === 4 && ui.names.every((n) => n.startsWith('배선안 ')), `기본 배선안 4개가 만들어짐 (${ui.names[0]})`);
  check(ui.dc.every((v) => v === 60), '모든 안의 설비용량이 바깥 프로그램 값(60 MW)');
  check(ui.stations.every((v) => v === Math.ceil(60000 / 6600)), `수배전반 수가 스테이션 용량에서 잡힘 (${ui.stations[0]}대)`);
  check(ui.cu === 20000, '금속 단가가 단가표 기준값을 따름');
  check(ui.topHidden && ui.theme === 'light', '머리말을 숨기고, 바깥에서 정한 바탕(밝게)을 따름');
  check(ui.noteShown && /견적기의 설계 조건/.test(ui.note) && /시험 단가/.test(ui.note), '안내 줄에 설계 조건·단가 출처 표시');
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
  await a.frame.click('.scn-tab.on .scn-act:has-text("복제")');
  await a.frame.waitForFunction(() => window.__pv.state.scenarios.length === 5);
  await a.page.waitForTimeout(700);
  const saved = await a.page.evaluate(() => window.last('state').state);
  check(saved.scenarios.length === 5 && saved.scenarios[4].params.station.count === 12, '복제한 안까지 상태 알림에 들어 있음');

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
  // 다시 한 발전소로: 잠금이 풀리고, 수배전반 수는 스테이션 용량에서 다시 잡힌다
  const nResQ = await a.page.evaluate(() => window.count('result'));
  await a.page.evaluate((design) => window.send('design', { design }), { ...DESIGN, dcMWp: 80, gcr: 0.4, inverters: 266, tilt: 30, plants: 0 });
  await a.page.waitForFunction((n) => window.count('result') > n && window.last('result').export.counts.stations < 80, nResQ, { timeout: 30000 });
  const resQ = await a.page.evaluate(() => window.last('result'));
  check(resQ.export.counts.stations === Math.ceil(80000 / 6600) && resQ.export.counts.inverters === 266 && (await a.frame.evaluate(() => !document.getElementById('f-station-count').disabled)), `한 발전소로 돌아가면 수배전반 ${resQ.export.counts.stations}대로 다시 잡히고 잠금이 풀림`);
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
  const back = await b.frame.evaluate(() => ({ n: window.__pv.state.scenarios.length, active: window.__pv.state.activeId, name: window.__pv.state.scenarios[4].params.name, st: window.__pv.state.scenarios[4].params.station.count, tab: window.__pv.state.tab }));
  check(back.n === 5 && back.active === keep.activeId && back.st === 12, `저장 상태가 되살아남 (${back.name}, 수배전반 ${back.st}대)`);
  check(back.tab === 'cables', '보던 탭도 되살아남');
  await b.ctx.close();

  // ── 3. 바깥 프로그램이 답하지 않는 경우: 기본 배선안으로 시작한다 ──
  const c = await openHost();
  await c.frame.waitForSelector('.kpi', { timeout: 20000 });
  const alone = await c.frame.evaluate(() => ({ n: window.__pv.state.scenarios.length, locked: document.getElementById('f-layout-dcMWp').disabled, note: document.getElementById('host-note').textContent, theme: document.documentElement.dataset.theme || '' }));
  check(alone.n === 4 && !alone.locked && /추정식/.test(alone.note) && alone.theme === '', '답이 없으면 기본 배선안으로 시작하고 입력을 잠그지 않음(바탕은 운영체제 설정)');
  await c.ctx.close();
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
