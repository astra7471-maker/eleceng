// 빌드된 단독 HTML 을 헤드리스 크롬으로 열어 화면을 찍고 기본 조작을 해 본다.
// 사용법: node scripts/smoke.mjs [스크린샷 저장 폴더]
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(process.argv[2] || join(root, 'dist', 'shots'));
mkdirSync(outDir, { recursive: true });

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

const url = pathToFileURL(join(root, 'dist', 'pv-cable-planner.html')).href;
const browser = await chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'] });
const problems = [];
let failed = false;
const check = (ok, msg) => {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${msg}`);
  if (!ok) failed = true;
};

async function open(width, height, scheme) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`[console] ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
  await page.goto(url);
  await page.waitForSelector('.kpi');
  await page.waitForTimeout(400);
  return { ctx, page };
}

// 1) 넓은 화면, 밝은 테마
{
  const { ctx, page } = await open(1500, 1000, 'light');
  await page.screenshot({ path: join(outDir, '01-desktop-light.png') });
  const kpi = await page.locator('.kpi-v').first().innerText();
  check(/\d/.test(kpi), `핵심 수치 표시: ${kpi.replace(/\s+/g, ' ')}`);
  check((await page.locator('.scn-tab').count()) === 4, '예시 시나리오 4개 (33kV 내부망 포함)');
  check((await page.locator('#panel table tbody tr').count()) > 3, '물량표 행이 있음');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, `가로 넘침 없음 (${overflow}px)`);

  // 수배전반 수 변경 → 결과가 바뀌는지
  const before = await page.locator('#sec-station .sec-sum').innerText();
  await page.fill('#f-station-count', '32');
  await page.waitForTimeout(600);
  const after = await page.locator('#sec-station .sec-sum').innerText();
  check(before !== after && /32대/.test(after), '수배전반 수 32 로 변경 반영');

  // 인버터 배치 전환
  await page.locator('#f-inverter-placement .seg-b', { hasText: '어레이 내부' }).click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(outDir, '02-desktop-center.png') });
  await page.locator('#f-inverter-placement .seg-b', { hasText: '수배전반 옆' }).click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: join(outDir, '03-desktop-station.png') });
  check((await page.locator('.kpi').count()) === 6, '배치 전환 후에도 핵심 수치 6개');

  // 탭 순회
  for (const [name, sel] of [['수배전반 · 피더', 'table'], ['시나리오 비교', '.hbar-row'], ['케이블 DB', 'table.db'], ['계산 가정', '.notes'], ['스윕 분석', '#sweep-run']]) {
    await page.locator('.tab', { hasText: name }).click();
    await page.waitForTimeout(name === '시나리오 비교' ? 900 : 200);
    check((await page.locator(`#panel ${sel}`).count()) > 0, `탭 “${name}” 내용 표시`);
    if (name === '시나리오 비교') {
      await page.waitForFunction(() => document.querySelectorAll('#panel .minimap canvas').length === 4, null, { timeout: 20000 });
      await page.waitForTimeout(400);
      const drawn = await page.evaluate(() =>
        Array.from(document.querySelectorAll('#panel .minimap canvas')).map((c) => {
          const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          const seen = new Set();
          for (let i = 0; i < d.length; i += 4 * 53) seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
          return seen.size;
        }),
      );
      check(drawn.length === 4 && drawn.every((n) => n > 12), `비교 탭 배선도 미리보기 4개 (${drawn.join(', ')}색)`);
      await page.screenshot({ path: join(outDir, '04-compare.png'), fullPage: true });
    }
  }
  // 스윕
  await page.fill('#sweep-values', '8, 16, 32');
  await page.click('#sweep-run');
  await page.waitForFunction(() => document.querySelectorAll('#panel .chart-panel').length >= 4, null, { timeout: 60000 });
  await page.waitForTimeout(200);
  check((await page.locator('#panel .chart-panel').count()) === 4, '스윕 차트 패널 4개(배치 방식별)');
  check((await page.locator('#panel table tbody tr').count()) === 12, '스윕 표 12행');
  await page.locator('#panel').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(outDir, '05-sweep.png'), fullPage: true });
  // 굵기 스윕: DC 스트링 굵기를 고정값으로 바꿔 가며
  await page.selectOption('#sweep-axis', 'dcSize');
  await page.selectOption('#sweep-series', 'none');
  await page.click('#sweep-run');
  await page.waitForFunction(() => document.querySelectorAll('#panel table tbody tr').length === 4, null, { timeout: 60000 });
  const dcRows = await page.locator('#panel table tbody tr').allInnerTexts();
  check(/^4 ㎟/.test(dcRows[0]) && /^16 ㎟/.test(dcRows[3]), 'DC 스트링 굵기 스윕(4·6·10·16㎟)');

  // 배선도: 수배전반 끌어 옮기기
  await page.locator('.scn-name').first().click();
  await page.waitForTimeout(500);
  await page.locator('.map-canvas').scrollIntoViewIfNeeded();
  const pos = await page.evaluate(() => {
    const c = document.querySelector('.map-canvas').getBoundingClientRect();
    return { x: c.left, y: c.top, w: c.width, h: c.height };
  });
  check(pos.w > 600 && pos.h > 300, `배선도 크기 ${Math.round(pos.w)}×${Math.round(pos.h)}`);
  // 캔버스가 실제로 그려졌는지(배경색과 다른 픽셀 비율)
  const painted = await page.evaluate(() => {
    const c = document.querySelector('.map-canvas');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const seen = new Set();
    for (let i = 0; i < d.length; i += 4 * 97) seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
    return seen.size;
  });
  check(painted > 12, `배선도에 여러 색이 그려짐 (${painted}색)`);
  await page.screenshot({ path: join(outDir, '06-map.png'), clip: { x: pos.x, y: pos.y, width: pos.w, height: pos.h } });
  await ctx.close();
}

// 1-b) 조작: 끌어 옮기기, 부지 편집, 시나리오 관리, 저장
{
  const { ctx, page } = await open(1500, 1000, 'light');
  const at = (fn) => page.evaluate(fn);
  const screenOf = (expr) =>
    page.evaluate((e) => {
      const { map, result } = window.__pv;
      const t = new Function('result', `return ${e}`)(result);
      const b = map.canvas.getBoundingClientRect();
      return { x: b.left + map.ox + t.x * map.scale, y: b.top + map.oy - t.y * map.scale };
    }, expr);
  const drag = async (from, dx, dy) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 4 });
    await page.mouse.move(from.x + dx, from.y + dy, { steps: 4 });
    await page.waitForTimeout(120);
    await page.mouse.up();
    await page.waitForTimeout(350);
  };

  // 배선도 둘레: 표시 단추가 범례를 겸하고, 아래에는 기호 범례와 내보내기만 둔다
  const chipOf = (label) =>
    page.evaluate((label) => {
      const b = [...document.querySelectorAll('#map-tools .chip')].find((c) => c.querySelector('.chip-t') && c.querySelector('.chip-t').textContent === label);
      return b ? { on: b.getAttribute('aria-pressed') === 'true', note: b.querySelector('.chip-n') ? b.querySelector('.chip-n').textContent : '' } : null;
    }, label);
  const frame0 = await at(() => ({
    chips: [...document.querySelectorAll('#map-tools .chip .chip-t')].map((e) => e.textContent).join(' | '),
    legend: document.querySelector('#map-legend').textContent,
    foot: !!document.querySelector('.map-foot #map-legend') && !!document.querySelector('.map-foot #dxf-copy'),
    acts: [...document.querySelectorAll('#scn-acts .scn-act')].map((e) => e.textContent).join(' | '),
    inTab: document.querySelectorAll('.scn-tab .scn-act').length,
    zones: window.__pv.state.layers.zones,
    kpiCols: getComputedStyle(document.querySelector('#kpis')).gridTemplateColumns.split(' ').length,
  }));
  check(frame0.chips === 'DC 스트링 | 저압 AC | 22.9kV | 인버터 | 구역 색 | 이름표', `표시 단추 = 범례 (${frame0.chips})`);
  check(/수배전반/.test(frame0.legend) && /변전소\(연계점\)/.test(frame0.legend) && frame0.foot && !(await at(() => !!document.querySelector('.titleblock, .tb-cells'))), '배선도 아래에는 기호 범례와 DXF 내보내기만 (표제란 없음)');
  check(frame0.acts === '이름 바꾸기 | 복제 | 삭제' && frame0.inTab === 0, '이름 바꾸기·복제·삭제는 탭 줄 오른쪽에 따로 둠');
  check(frame0.kpiCols === 6, '핵심 수치 여섯 칸이 한 줄');
  // 구역 색은 끈 채로 시작하고, 켜면 수배전반별 색이 칠해진다
  const zoneOff = await chipOf('구역 색');
  check(frame0.zones === false && zoneOff && !zoneOff.on, '구역 색은 끈 채로 시작');
  // DC 스트링: 넓게 볼 때는 숨기고(단추에 안내), 확대하면 행마다 나타난다
  const dcFar = await chipOf('DC 스트링');
  const farShown = await at(() => window.__pv.map.dcShown);
  for (let i = 0; i < 4; i++) await page.locator('#map-tools .chip.sq', { hasText: '+' }).click();
  await page.waitForTimeout(250);
  const dcNear = await chipOf('DC 스트링');
  const nearShown = await at(() => window.__pv.map.dcShown);
  check(dcFar.on && /확대하면 보임/.test(dcFar.note) && !farShown && dcNear.on && dcNear.note === '' && nearShown, 'DC 스트링은 넓게 볼 때 숨기고(단추에 “확대하면 보임”), 확대하면 나타남');
  await page.screenshot({ path: join(outDir, '06b-map-zoom.png') });
  await page.locator('#map-tools .chip.sq', { hasText: '맞춤' }).click();
  await page.waitForTimeout(250);
  check(!(await at(() => window.__pv.map.dcShown)) && /확대하면 보임/.test((await chipOf('DC 스트링')).note), '맞춤으로 돌아오면 다시 큰 줄기만');

  // 수배전반 위에 올리면 툴팁, 누르면 선택, 끌면 수동 위치
  const s0 = await screenOf('result.stations[4]');
  await page.mouse.move(s0.x, s0.y);
  await page.waitForTimeout(150);
  check(await page.locator('.map-tip').isVisible(), '수배전반 툴팁 표시');
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(200);
  check(/T05/.test(await page.locator('#inspect').innerText()), '수배전반을 눌러 선택');
  const lenBefore = await at(() => window.__pv.result.stations[4].colLen);
  const s0b = await screenOf('result.stations[4]');
  check(Math.abs(s0b.y - s0.y) < 1, '선택해도 배선도가 밀리지 않음');
  await page.screenshot({ path: join(outDir, '06c-map-selected.png') });
  await drag(s0b, 90, -70);
  const st = await at(() => ({ manual: window.__pv.result.stations[4].manual, len: window.__pv.result.stations[4].colLen, n: Object.keys(window.__pv.state.scenarios[0].params.station.overrides).length }));
  check(st.manual && st.n === 1 && Math.abs(st.len - lenBefore) > 1, `수배전반 끌어 옮김 → 저압 길이 ${Math.round(lenBefore)} → ${Math.round(st.len)} m`);
  await page.locator('#inspect button', { hasText: '자동 위치로' }).click();
  await page.waitForTimeout(300);
  check(!(await at(() => window.__pv.result.stations[4].manual)), '자동 위치로 되돌림');
  await page.locator('#inspect button', { hasText: '선택 해제' }).click();

  // 변전소 끌어 옮기기
  const sub = await screenOf('result.substation');
  const mvBefore = await at(() => window.__pv.result.stat.mv.circuitLen);
  await drag(sub, 300, -5);
  const subAfter = await at(() => ({ preset: window.__pv.state.scenarios[0].params.mv.substation.preset, mv: window.__pv.result.stat.mv.circuitLen }));
  check(subAfter.preset === 'custom' && Math.abs(subAfter.mv - mvBefore) > 1, `변전소 끌어 옮김 → 내부망 회로 ${Math.round(mvBefore)} → ${Math.round(subAfter.mv)} m`);
  check((await page.inputValue('#f-mv-substation-preset')) === 'custom', '변전소 위치 선택이 “직접 지정”으로 바뀜');

  // 부지 편집: 꼭짓점 끌기
  await page.locator('.chip', { hasText: '부지 편집' }).click();
  const v2 = await screenOf('({x: result.site.poly[2][0], y: result.site.poly[2][1]})');
  const areaBefore = await at(() => window.__pv.result.site.area);
  await drag(v2, -160, 120);
  const site = await at(() => ({ mode: window.__pv.result.params.site.mode, area: window.__pv.result.site.area, n: window.__pv.result.site.poly.length, mwp: window.__pv.result.totals.dcKwp / 1000 }));
  check(site.mode === 'polygon' && site.area < areaBefore * 0.97, `부지 꼭짓점 끌기 → 면적 ${(areaBefore / 1e4).toFixed(1)} → ${(site.area / 1e4).toFixed(1)} ha, ${site.mwp.toFixed(1)} MWp`);
  check((await page.locator('.warn').count()) > 0, '용량 부족 경고 표시');
  await page.screenshot({ path: join(outDir, '09-site-edit.png') });
  await page.locator('.chip', { hasText: '부지 편집' }).click();

  // 예시 부지 · 목표 용량 맞춤
  await page.selectOption('#f-site-shape', 'irregular');
  await page.waitForTimeout(600);
  check((await at(() => window.__pv.result.site.poly.length)) === 9, '예시 부지(불규칙) 적용');
  await page.screenshot({ path: join(outDir, '10-irregular.png') });
  await page.selectOption('#f-site-shape', 'custom');
  await page.waitForTimeout(300);
  if ((await page.locator('#site-coords-box').getAttribute('open')) === null) await page.locator('#site-coords-box summary').click();
  await page.fill('#f-site-coords', '0, 0\n900, 0\n900, 500\n0, 500');
  await page.locator('#site-coords-box button', { hasText: '적용' }).first().click();
  await page.waitForTimeout(400);
  const small = await at(() => window.__pv.result.totals.fitKwp / 1000);
  await page.locator('#site-coords-box button', { hasText: '목표 용량에 맞게' }).click();
  await page.waitForTimeout(800);
  const fit = await at(() => window.__pv.result.totals.fitKwp / 1000);
  check(small < 60 && fit >= 100 && fit < 110, `좌표 입력 ${small.toFixed(1)} MWp → 크기 맞춤 ${fit.toFixed(1)} MWp`);

  // 케이블·인버터 형식 변경
  await page.locator('#sec-cables > summary').click();
  await page.selectOption('#f-cables-lv-family', 'lv-cu');
  await page.waitForTimeout(500);
  check(/TFR-CV 1C \(동\)/.test(await page.locator('#panel').innerText()), '저압 케이블을 동으로 바꾸면 물량표에 반영');
  await page.locator('#f-inverter-type .seg-b', { hasText: '센트럴' }).click();
  await page.waitForTimeout(700);
  check(/DC 간선/.test(await page.locator('#panel').innerText()), '센트럴 인버터 → DC 간선 물량');
  check((await page.locator('#f-inverter-placement .seg-b').count()) === 3, '센트럴에서는 배치 선택지가 3개(수배전반 옆 제외)');

  // 시나리오 복제 · 이름 · 삭제
  await page.locator('.scn-act', { hasText: '복제' }).click();
  await page.waitForTimeout(500);
  check((await page.locator('.scn-tab').count()) === 5, '시나리오 복제');
  await page.locator('.scn-act', { hasText: '이름' }).click();
  await page.fill('#scn-rename', '검토안 X');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  check(/검토안 X/.test(await page.locator('.scn-tab.on').innerText()), '시나리오 이름 바꾸기');
  await page.reload();
  await page.waitForSelector('.kpi');
  await page.waitForTimeout(400);
  check((await page.locator('.scn-tab').count()) === 5 && /검토안 X/.test(await page.locator('.scn-tab.on').innerText()), '새로고침 후에도 시나리오 유지(브라우저 저장)');
  await page.locator('.scn-act', { hasText: '삭제' }).click();
  await page.locator('.scn-act', { hasText: '삭제 확인' }).click();
  await page.waitForTimeout(400);
  check((await page.locator('.scn-tab').count()) === 4, '시나리오 삭제(두 번 눌러 확인)');

  // 내보내기 → 불러오기
  await page.locator('#data-menu > summary').click();
  await page.locator('#data-menu button', { hasText: '내보내기' }).click();
  await page.waitForTimeout(200);
  const json = await page.inputValue('#data-json');
  check(json.includes('pv-cable-planner') && JSON.parse(json).scenarios.length === 4, '시나리오 텍스트 내보내기');
  await page.locator('#data-menu button', { hasText: '불러오기' }).first().click();
  await page.waitForTimeout(900);
  check((await page.locator('.scn-tab').count()) === 8, '텍스트에서 시나리오 불러오기');
  await page.locator('#data-menu button', { hasText: '예시로 초기화' }).click();
  await page.locator('#data-menu button', { hasText: '모든 시나리오를 지우고' }).click();
  await page.waitForTimeout(600);
  check((await page.locator('.scn-tab').count()) === 4, '예시로 초기화');
  await ctx.close();
}

// 1-c) 새 기능: 자동 최적화, 부지 불러오기, 내보내기
{
  const { ctx, page } = await open(1500, 1000, 'light');
  const at = (fn) => page.evaluate(fn);
  // 핵심 수치: 트렌치 열 수와 총비용
  const kpis = await page.locator('#kpis').innerText();
  check(/총비용/.test(kpis) && /노선/.test(kpis) && /열/.test(kpis), '핵심 수치에 총비용·트렌치 열 수 표시');

  // 비용 최적 인버터 배치
  await page.locator('#f-inverter-placement .seg-b', { hasText: '비용 최적' }).click();
  await page.waitForTimeout(700);
  const auto = await at(() => ({ pl: window.__pv.result.params.inverter.placement, road: window.__pv.result.totals.onRoadDevices, n: window.__pv.result.totals.nDevices }));
  check(auto.pl === 'auto' && auto.road < auto.n, `비용 최적 배치: ${auto.n}대 중 ${auto.road}대 도로변`);
  await page.screenshot({ path: join(outDir, '11-auto-placement.png') });
  await page.locator('#f-inverter-placement .seg-b', { hasText: '도로변' }).click();
  await page.waitForTimeout(500);

  // 자동 최적화
  await page.locator('.tab', { hasText: '자동 최적화' }).click();
  await page.fill('#opt-stations', '12, 16, 20');
  await page.keyboard.press('Tab');
  await page.waitForTimeout(200);
  check(/72개 조합/.test(await page.locator('#opt-run').innerText()), '조합 수 표시 (배치 3 × 집전 2 × 수배전반 3 × 전압 2 × 도체 2 = 72)');
  await page.click('#opt-run');
  await page.waitForSelector('#opt-best', { timeout: 120000 });
  await page.waitForTimeout(300);
  const opt = await at(() => {
    const r = window.__pvOpt();
    return r ? { runs: r.runs.length, feasible: r.feasibleCount, best: r.runs[r.best].value, min: Math.min(...r.runs.filter((x) => x.feasible).map((x) => x.value)), effects: r.effects.length } : null;
  });
  check(opt && opt.runs === 72 && Math.abs(opt.best - opt.min) < 1e-9, `최적화 72개 조합 계산, 최적 ${opt ? opt.best.toFixed(1) : '?'} 억원이 최솟값`);
  check((await page.locator('#panel .eff').count()) === opt.effects && opt.effects === 5 && /내부망 전압/.test(await page.locator('#panel').innerText()), '선택지별 영향 5개 변수(내부망 전압 포함)');
  check((await page.locator('#panel svg.scatter circle.pt').count()) === opt.feasible, `산점도 점 ${opt.feasible}개`);
  check((await page.locator('#opt-rank tbody tr').count()) === Math.min(20, opt.feasible), '상위 안 표');
  const sensRows = await page.locator('#opt-sens tbody tr').allInnerTexts();
  check(sensRows.length >= 6 && sensRows.some((t) => /→/.test(t)) && /전기동 단가/.test(sensRows[0]), `단가 가정 민감도 표 ${sensRows.length}행`);
  const row33 = sensRows.find((t) => /33kV 설비 할증/.test(t)) || '';
  check(/내부망 전압 →/.test(row33) && /%/.test(row33), `민감도 표의 33kV 설비 할증 행: ${row33.replace(/\s+/g, ' ').slice(0, 90)}`);
  await page.locator('#panel').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(outDir, '12-optimize.png'), fullPage: true });
  // 2위 안 보기 → 시나리오로 추가
  await page.locator('#opt-rank tbody tr').nth(1).locator('button', { hasText: '보기' }).click();
  await page.waitForTimeout(200);
  check(/선택한 안 \(2위\)/.test(await page.locator('#panel').innerText()), '표에서 고른 안을 자세히 보기');
  await page.locator('#opt-best button', { hasText: '시나리오로 추가' }).click();
  await page.waitForTimeout(700);
  check((await page.locator('.scn-tab').count()) === 5 && /최적화/.test(await page.locator('.scn-tab.on').innerText()), '최적화 결과를 시나리오로 추가');
  // 산점도 위에 올리면 툴팁
  await page.locator('.tab', { hasText: '자동 최적화' }).click();
  await page.locator('#panel svg.scatter').scrollIntoViewIfNeeded();
  const pt = await page.locator('#panel svg.scatter circle.pt.par').first().boundingBox();
  if (pt) {
    await page.mouse.move(pt.x + pt.width / 2, pt.y + pt.height / 2);
    await page.waitForTimeout(150);
    check(await page.locator('#panel .chart-tip').last().isVisible(), '산점도 툴팁');
  }

  // KML 부지 불러오기 (전남 해안 근처 약 1.2 km × 0.9 km 사각형)
  const kml = `<?xml version="1.0"?><kml><Placemark><Polygon><outerBoundaryIs><LinearRing><coordinates>
    126.4000,34.8000,0 126.4131,34.8000,0 126.4131,34.8081,0 126.4000,34.8081,0 126.4000,34.8000,0
  </coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></kml>`;
  await page.selectOption('#f-site-shape', 'custom');
  await page.waitForTimeout(400);
  await page.fill('#f-site-coords', kml);
  await page.locator('#site-coords-box button', { hasText: '적용' }).first().click();
  await page.waitForTimeout(700);
  const site = await at(() => ({ area: window.__pv.result.site.area / 1e4, bb: window.__pv.result.site.bbox, n: window.__pv.result.site.poly.length }));
  // 경도 0.0131° × cos(34.804°) × 111.32 km = 1,197 m, 위도 0.0081° × 110.574 km = 896 m
  check(site.n === 4 && Math.abs(site.bb.maxX - 1197) < 3 && Math.abs(site.bb.maxY - 896) < 3, `KML 위경도 → m 변환 (${site.bb.maxX.toFixed(0)} × ${site.bb.maxY.toFixed(0)} m, ${site.area.toFixed(1)} ha)`);
  check(/KML/.test(await page.locator('#site-coords-box .f-msg').innerText()), 'KML 불러오기 안내 문구');
  // "위도, 경도" 순서 목록
  await page.fill('#f-site-coords', '34.8000, 126.4000\n34.8000, 126.4131\n34.8081, 126.4131\n34.8081, 126.4000');
  await page.locator('#site-coords-box button', { hasText: '적용' }).first().click();
  await page.waitForTimeout(600);
  const site2 = await at(() => window.__pv.result.site.bbox);
  check(Math.abs(site2.maxX - 1197) < 3 && Math.abs(site2.maxY - 896) < 3, '“위도, 경도” 순서 좌표도 같은 결과');
  // 잘못된 입력은 이유를 알려 준다
  await page.fill('#f-site-coords', '0, 0\n100, 100\n100, 0\n0, 100');
  await page.locator('#site-coords-box button', { hasText: '적용' }).first().click();
  await page.waitForTimeout(200);
  check(/교차/.test(await page.locator('#site-coords-box .f-msg').innerText()), '교차하는 경계는 거절하고 이유 표시');

  // 제외 구역: 추가 → 구조물이 비켜남 → 끌어 옮기기 → 지우기
  await page.locator('#f-site-shape').selectOption('lshape');
  await page.waitForTimeout(600);
  const before = await at(() => ({ fit: window.__pv.result.totals.fitKwp, area: window.__pv.result.site.area }));
  await page.locator('.chip', { hasText: '부지 편집' }).click();
  await page.locator('.map-canvas').scrollIntoViewIfNeeded();
  await page.click('#hole-add');
  await page.waitForTimeout(600);
  const withHole = await at(() => {
    const r = window.__pv.result;
    const hole = r.site.holes[0];
    const xs = hole.map((q) => q[0]);
    const ys = hole.map((q) => q[1]);
    const hd = r.dims.tableDepth / 2;
    const inside = r.tables.filter((T) => T.x1 > Math.min(...xs) && T.x0 < Math.max(...xs) && T.y + hd > Math.min(...ys) && T.y - hd < Math.max(...ys)).length;
    return { n: r.site.holes.length, fit: r.totals.fitKwp, area: r.site.area, inside, cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2, errors: r.warnings.filter((w) => w.level === 'error').length };
  });
  check(withHole.n === 1 && withHole.fit < before.fit && withHole.area < before.area && withHole.inside === 0 && withHole.errors === 0, `제외 구역 추가 → 수용 용량 ${(before.fit / 1000).toFixed(1)} → ${(withHole.fit / 1000).toFixed(1)} MWp, 구역 안 구조물 ${withHole.inside}개`);
  await page.screenshot({ path: join(outDir, '14-hole.png') });
  const hp = await page.evaluate(({ cx, cy }) => {
    const m = window.__pv.map;
    const b = m.canvas.getBoundingClientRect();
    // 구역 중심에서 조금 비켜 잡는다(이 예시 부지는 중심 근처에 부지 꼭짓점이 있어 그쪽이 먼저 잡힌다)
    return { x: b.left + m.ox + (cx - 30) * m.scale, y: b.top + m.oy - (cy - 25) * m.scale };
  }, withHole);
  await page.mouse.move(hp.x, hp.y);
  await page.mouse.down();
  await page.mouse.move(hp.x + 80, hp.y + 30, { steps: 5 });
  await page.waitForTimeout(120);
  await page.mouse.up();
  await page.waitForTimeout(500);
  const movedHole = await at(() => {
    const hole = window.__pv.result.site.holes[0];
    return { cx: (Math.min(...hole.map((q) => q[0])) + Math.max(...hole.map((q) => q[0]))) / 2, n: window.__pv.result.site.holes.length };
  });
  check(movedHole.n === 1 && movedHole.cx > withHole.cx + 30, `제외 구역 끌어 옮기기 (x ${withHole.cx.toFixed(0)} → ${movedHole.cx.toFixed(0)} m)`);
  check(/제외 구역 1곳/.test(await page.locator('#sec-site').innerText()), '입력 패널에 제외 구역 수 표시');
  await page.locator('#sec-site button', { hasText: '모두 지우기' }).click();
  await page.waitForTimeout(500);
  check((await at(() => window.__pv.result.site.holes.length)) === 0, '제외 구역 모두 지우기');
  await page.locator('.chip', { hasText: '부지 편집' }).click();
  await page.selectOption('#f-site-shape', 'auto');
  await page.waitForTimeout(500);

  // 굵기 종류 수 제한
  await page.locator('#sec-cables > summary').click();
  await page.locator('#adv-cables > summary').click();
  await page.fill('#f-cables-lv-maxSizes', '1');
  await page.waitForTimeout(500);
  const kinds = await at(() => new Set(window.__pv.result.boq.filter((b) => b.cat === 'lv').map((b) => b.size)).size);
  check(kinds === 1, `저압 굵기 종류 수 1로 제한 → ${kinds}종`);
  await page.fill('#f-cables-lv-maxSizes', '0');
  await page.waitForTimeout(400);
  check(/포설/.test(await page.locator('#kpis').innerText()), '총비용에 포설·단말 공사비 표시');

  // 단선 구성도
  await page.locator('.tab', { hasText: '수배전반 · 피더' }).click();
  await page.waitForTimeout(200);
  const sld = await at(() => ({ st: document.querySelectorAll('#panel svg.sld .st').length, fd: document.querySelectorAll('#panel svg.sld .fd').length, n: window.__pv.result.stations.length, f: window.__pv.result.feeders.length }));
  check(sld.st === sld.n && sld.fd === sld.f && sld.n > 0, `단선 구성도: 수배전반 ${sld.st}대, 피더 ${sld.fd}회선`);
  await page.locator('#panel svg.sld .st').nth(2).click();
  await page.waitForTimeout(200);
  check(/선택 해제/.test(await page.locator('#inspect').innerText()) && (await page.locator('#panel svg.sld .st.on').count()) === 1, '단선 구성도에서 수배전반을 누르면 배선도에서 선택');
  await page.locator('#panel svg.sld').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(outDir, '15-sld.png') });
  await page.locator('#inspect button', { hasText: '선택 해제' }).click();

  // 케이블 스케줄 CSV (헤드리스에서는 클립보드가 막혀 있을 수 있으므로 두 경로 모두 허용)
  await page.locator('.tab', { hasText: '수배전반 · 피더' }).click();
  await page.locator('#panel .export button', { hasText: 'CSV 복사' }).first().click();
  await page.waitForTimeout(300);
  const st = await page.locator('#panel .export .status').first().innerText();
  check(/복사/.test(st), `케이블 스케줄 내보내기 (${st})`);

  // DXF 저장
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dxf-save')]);
  const dxfPath = join(outDir, 'export.dxf');
  await dl.saveAs(dxfPath);
  const dxf = readFileSync(dxfPath, 'utf8');
  const count = (name) => (dxf.match(new RegExp(`\\r\\n8\\r\\n${name}\\r\\n`, 'g')) || []).length;
  check(dxf.startsWith('0\r\nSECTION') && dxf.trimEnd().endsWith('EOF') && count('MV') > 5 && count('TABLE') > 1000 && count('STATION') >= 20, `DXF 저장 (${(dxf.length / 1024).toFixed(0)} KB, MV 선 ${count('MV')}, 구조물 선 ${count('TABLE')})`);
  writeFileSync(join(outDir, 'export-routes.dxf'), await at(() => window.__pvDxf(false)));
  await ctx.close();
}

// 1-d) 33kV 내부망: 전압 전환, 표기, 전압 비교, 최적화의 전압 선택지
{
  const { ctx, page } = await open(1500, 1000, 'light');
  const at = (fn) => page.evaluate(fn);
  const snap = () =>
    at(() => {
      const r = window.__pv.result;
      const p = window.__pv.state.scenarios.find((s) => s.id === window.__pv.state.activeId).params;
      return { kv: r.mvKv, fam: r.params.cables.mv.family, stored: p.cables.mv.family, cap: p.mv.feederMaxMva, feeders: r.feeders.length, mvCost: r.stat.mv.cost, station: r.cost.station, premium: r.cost.stationPremium, total: r.cost.total, pct: r.params.econ.equip33Pct, errors: r.warnings.filter((w) => w.level === 'error').length };
    });
  const a = await snap();
  await page.waitForFunction(() => /33kV 로 바꾸면/.test(document.querySelector('#mv-volt-note').textContent), null, { timeout: 15000 });
  const noteA = await page.locator('#mv-volt-note').innerText();
  await page.locator('#f-mv-voltageKv .seg-b', { hasText: '33kV' }).click();
  await page.waitForTimeout(700);
  const b = await snap();
  check(a.kv === 22.9 && b.kv === 33 && b.fam === 'mv33-cu' && b.stored === 'mv33-cu' && Math.abs(b.cap - 21.6) < 1e-9, `33kV 로 전환 → 케이블 ${b.fam}, 피더 한도 ${a.cap} → ${b.cap} MVA`);
  check(b.feeders < a.feeders && b.mvCost < a.mvCost && b.premium > 0 && Math.abs(b.station - a.station - b.premium) < 1 && b.errors === 0, `피더 ${a.feeders} → ${b.feeders}회선, 내부망 케이블 ${(a.mvCost / 1e8).toFixed(1)} → ${(b.mvCost / 1e8).toFixed(1)} 억원, 설비 할증 ${(b.premium / 1e8).toFixed(1)} 억원`);
  const texts = await at(() => ({ sec: document.querySelector('#sec-station .sec-title').textContent, kpi: document.querySelector('#kpis').textContent, chips: document.querySelector('#map-tools').textContent, amps: document.querySelector('#sec-mv').textContent }));
  check(/33kV 수배전반/.test(texts.sec) && /33kV/.test(texts.kpi) && !/22\.9kV/.test(texts.kpi) && /33kV/.test(texts.chips), '입력 패널·핵심 수치·표시 단추(범례를 겸함)가 33kV 로 바뀜');
  check(/21\.6 MVA = 378 A/.test(texts.amps), '피더 한도를 전류로 함께 표시 (21.6 MVA = 378 A)');
  // 전압 비교: 다른 전압으로 바꿨을 때의 총비용 차이가 실제 계산과 같다
  await page.waitForFunction(() => /22\.9kV 로 바꾸면/.test(document.querySelector('#mv-volt-note').textContent), null, { timeout: 15000 });
  const noteB = await page.locator('#mv-volt-note').innerText();
  const eokOf = (t) => Number((/총비용\s*([\d.,]+)\s*억원/.exec(t) || [])[1].replace(/,/g, ''));
  check(Math.abs(eokOf(noteA) - b.total / 1e8) < 0.06 && Math.abs(eokOf(noteB) - a.total / 1e8) < 0.06, `전압 비교의 총비용이 실제 전환 결과와 일치 (33kV ${eokOf(noteA)} · 22.9kV ${eokOf(noteB)} 억원)`);
  const even = Number((/할증이\s*([\d.]+)%\s*아래면/.exec(noteB) || [])[1]);
  // 손익분기 할증: 그 값으로 바꾸면 두 전압의 총비용이 같아진다
  const base33 = b.station - b.premium;
  const evenCalc = ((a.total - (b.total - b.premium)) / base33) * 100;
  check(Number.isFinite(even) && Math.abs(even - evenCalc) < 0.06 && even > 0, `손익분기 설비 할증 ${even}% (계산 ${evenCalc.toFixed(2)}%, 지금 가정 ${b.pct}%)`);
  await page.locator('#sec-mv').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(outDir, '16-33kv.png') });
  await page.locator('#sec-mv').screenshot({ path: join(outDir, '16-33kv-form.png') });
  // 물량표·케이블 DB·단선도
  await page.locator('.tab', { hasText: '물량표' }).click();
  await page.waitForTimeout(200);
  const boq = await page.locator('#panel').innerText();
  check(/18\/30\(36\)kV XLPE 1C \(동\)/.test(boq) && /33kV/.test(boq), '물량표에 33kV 케이블 계열');
  await page.locator('.tab', { hasText: '수배전반 · 피더' }).click();
  await page.waitForTimeout(200);
  check(/33kV 단선 구성도/.test(await page.locator('#panel').innerText()) && /33 kV 모선/.test(await page.locator('#panel svg.sld').innerHTML()), '단선 구성도가 33kV 모선으로');
  await page.locator('.tab', { hasText: '케이블 DB' }).click();
  await page.waitForTimeout(200);
  const db = await page.locator('#panel').innerText();
  check(/IEC 60502-2/.test(db) && /주요 외/.test(db) && (await page.locator('#price-mv33-al-630').count()) === 1, '케이블 DB 에 33kV 계열 표');
  // 케이블 종류 선택지는 그 전압 등급의 계열만
  await page.locator('#sec-cables > summary').click();
  const famOpts = await page.locator('#f-cables-mv-family option').allInnerTexts();
  check(famOpts.length === 2 && famOpts.every((t) => /18\/30/.test(t)), `33kV 에서는 18/30kV 계열만 고를 수 있음 (${famOpts.length}종)`);
  await page.selectOption('#f-cables-mv-family', 'mv33-al');
  await page.waitForTimeout(500);
  check((await at(() => window.__pv.result.boq.filter((x) => x.cat === 'mv').every((x) => x.family === 'mv33-al'))) === true, '33kV 알루미늄으로 변경 반영');
  await page.selectOption('#f-cables-mv-family', 'mv33-cu');
  await page.waitForTimeout(500);
  // 되돌리기
  await page.locator('#f-mv-voltageKv .seg-b', { hasText: '22.9kV' }).click();
  await page.waitForTimeout(700);
  const c = await snap();
  check(c.kv === 22.9 && c.fam === 'mv-cu' && Math.abs(c.cap - 15) < 1e-9 && Math.abs(c.total - a.total) < 1, '22.9kV 로 되돌리면 처음 결과와 같음');
  // 예시 D 는 A 에서 전압만 바꾼 것
  await page.locator('.scn-name', { hasText: '33kV' }).click();
  await page.waitForTimeout(600);
  const d = await snap();
  check(d.kv === 33 && Math.abs(d.total - b.total) < 1, `예시 D(33kV) 총비용 ${(d.total / 1e8).toFixed(1)} 억원 = 예시 A 에서 전압만 바꾼 결과`);
  // 시나리오 비교표에 전압과 할증 행
  await page.locator('.tab', { hasText: '시나리오 비교' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#panel .minimap canvas').length === 4, null, { timeout: 20000 });
  const cmp = await page.locator('#panel table.cmp').innerText();
  check(/내부망 전압/.test(cmp) && /33kV 설비 할증/.test(cmp) && /22\.9/.test(cmp) && /33\.0/.test(cmp), '비교표에 내부망 전압·33kV 할증 행');
  await page.locator('#panel').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(outDir, '17-33kv-compare.png'), fullPage: true });
  // 스윕: 전압별로 나눠 보기
  await page.locator('.tab', { hasText: '스윕 분석' }).click();
  await page.selectOption('#sweep-axis', 'stations');
  await page.selectOption('#sweep-series', 'voltage');
  await page.fill('#sweep-values', '12, 20');
  await page.click('#sweep-run');
  await page.waitForFunction(() => document.querySelectorAll('#panel table tbody tr').length === 4, null, { timeout: 60000 });
  const swTitles = await page.locator('#panel .chart-panel').allInnerTexts();
  check(swTitles.length === 2 && /22\.9kV/.test(swTitles[0]) && /33kV/.test(swTitles[1]), '스윕을 내부망 전압별로 나눠 보기');
  await ctx.close();
}

// 1-e) 33kV 가 생기기 전에 저장한 목록: 33kV 예시가 한 번만 덧붙고, 지우면 다시 생기지 않는다
{
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
  await page.addInitScript(() => {
    if (sessionStorage.getItem('pv-test-seeded')) return;
    sessionStorage.setItem('pv-test-seeded', '1');
    localStorage.setItem('pv-cable-planner:v2', JSON.stringify({ scenarios: [{ id: 'old1', params: { v: 3, name: '내 검토안', station: { count: 16 }, mv: { voltageKv: 22.9, feederMaxMva: 12 }, cables: { mv: { family: 'mv-al' } } } }], activeId: 'old1', opt: { objective: 'total', stations: '12, 16', maxMva: 8.7, sel: { placement: ['roadside'], collector: [], mvFamily: ['mv-cu', 'mv-al'], topology: [], sizing: [] } }, layers: { zones: true, dc: true, labels: false } }));
  });
  await page.goto(url);
  await page.waitForSelector('.kpi');
  await page.waitForTimeout(500);
  const names = await page.locator('.scn-tab').allInnerTexts();
  const kept = await page.evaluate(() => {
    const r = window.__pv.result;
    return { n: r.params.station.count, cap: r.params.mv.feederMaxMva, fam: r.params.cables.mv.family, kv: r.mvKv, sel: window.__pv.state.opt.sel.voltage };
  });
  check(names.length === 2 && /내 검토안/.test(names[0]) && /33kV/.test(names[1]), `예전 저장 목록에 33kV 예시가 덧붙음 (${names.map((t) => t.split('\n')[0]).join(' / ')})`);
  check(kept.n === 16 && kept.cap === 12 && kept.fam === 'mv-al' && kept.kv === 22.9, '저장돼 있던 시나리오의 값은 그대로');
  check(Array.isArray(kept.sel) && kept.sel.length === 2, '최적화 선택지에 내부망 전압이 기본으로 들어감');
  // 구역 색을 기본으로 켜 두던 때의 저장본: 구역 색만 한 번 끄고, 다른 표시 설정은 그대로 둔다
  const lay0 = await page.evaluate(() => ({ ...window.__pv.state.layers }));
  check(lay0.zones === false && lay0.labels === false && lay0.dc === true, '예전 저장본의 구역 색은 한 번만 끄고 다른 표시 설정은 그대로');
  // 다시 켜면 그 뒤로는 켠 대로 남는다
  await page.locator('#map-tools .chip', { hasText: '구역 색' }).click();
  await page.waitForTimeout(700);
  await page.reload();
  await page.waitForSelector('.kpi');
  await page.waitForTimeout(400);
  const lay1 = await page.evaluate(() => ({ zones: window.__pv.state.layers.zones, rev: JSON.parse(localStorage.getItem('pv-cable-planner:v2')).uiRev }));
  check(lay1.zones === true && lay1.rev === 2, '구역 색을 다시 켜면 새로 고쳐도 켠 대로 남음');
  await page.locator('.scn-name', { hasText: '33kV' }).click();
  await page.waitForTimeout(500);
  // 삭제는 3.5초 안에 두 번 눌러야 한다. 기계가 바빠 그 시간을 넘기면 한 번 더 시도한다.
  for (let attempt = 0; attempt < 3 && (await page.locator('.scn-tab').count()) > 1; attempt++) {
    await page.locator('.scn-act', { hasText: '삭제' }).click();
    await page.locator('.scn-act', { hasText: '삭제 확인' }).click();
    await page.waitForTimeout(700);
  }
  const afterDelete = await page.locator('.scn-tab').allInnerTexts();
  check(afterDelete.length === 1 && /내 검토안/.test(afterDelete[0]), `33kV 예시 삭제 (남은 시나리오: ${afterDelete.map((t) => t.split('\n')[0]).join(' / ')})`);
  await page.reload();
  await page.waitForSelector('.kpi');
  await page.waitForTimeout(400);
  const afterReload = await page.evaluate(() => ({ tabs: Array.from(document.querySelectorAll('.scn-name')).map((b) => b.textContent), stored: JSON.parse(localStorage.getItem('pv-cable-planner:v2') || '{}') }));
  check(afterReload.tabs.length === 1, `지운 33kV 예시는 새로 고쳐도 다시 생기지 않음 (화면 ${afterReload.tabs.join(' / ')} · 저장 ${(afterReload.stored.scenarios || []).map((x) => x.params.name).join(' / ')} · seedRev ${afterReload.stored.seedRev})`);
  await ctx.close();
}

// 2) 넓은 화면, 어두운 테마
{
  const { ctx, page } = await open(1500, 1000, 'dark');
  await page.screenshot({ path: join(outDir, '07-desktop-dark.png') });
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  check(bg !== 'rgb(236, 239, 241)', `어두운 테마 배경 적용 (${bg})`);
  await ctx.close();
}

// 3) 휴대폰 폭
{
  const { ctx, page } = await open(400, 860, 'light');
  await page.screenshot({ path: join(outDir, '08-phone.png'), fullPage: true });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, `휴대폰 폭에서 가로 넘침 없음 (${overflow}px)`);
  await ctx.close();
}

await browser.close();
for (const p of problems) console.log(p);
check(problems.length === 0, `콘솔 오류 없음 (${problems.length}건)`);
console.log(`스크린샷: ${outDir}`);
process.exit(failed ? 1 : 0);
