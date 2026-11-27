// 빌드된 단독 HTML 을 헤드리스 크롬으로 열어 화면을 찍고 기본 조작을 해 본다.
// 사용법: node scripts/smoke.mjs [스크린샷 저장 폴더]
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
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
  check((await page.locator('.scn-tab').count()) === 3, '예시 시나리오 3개');
  check((await page.locator('#panel table tbody tr').count()) > 3, '물량표 행이 있음');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, `가로 넘침 없음 (${overflow}px)`);

  // 수배전반 수 변경 → 결과가 바뀌는지
  const before = await page.locator('.titleblock').innerText();
  await page.fill('#f-station-count', '32');
  await page.waitForTimeout(600);
  const after = await page.locator('.titleblock').innerText();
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
      await page.waitForFunction(() => document.querySelectorAll('#panel .minimap canvas').length === 3, null, { timeout: 20000 });
      await page.waitForTimeout(400);
      const drawn = await page.evaluate(() =>
        Array.from(document.querySelectorAll('#panel .minimap canvas')).map((c) => {
          const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          const seen = new Set();
          for (let i = 0; i < d.length; i += 4 * 53) seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
          return seen.size;
        }),
      );
      check(drawn.length === 3 && drawn.every((n) => n > 12), `비교 탭 배선도 미리보기 3개 (${drawn.join(', ')}색)`);
      await page.screenshot({ path: join(outDir, '04-compare.png'), fullPage: true });
    }
  }
  // 스윕
  await page.fill('#sweep-values', '8, 16, 32');
  await page.click('#sweep-run');
  await page.waitForFunction(() => document.querySelectorAll('#panel .chart-panel').length >= 3, null, { timeout: 60000 });
  await page.waitForTimeout(200);
  check((await page.locator('#panel .chart-panel').count()) === 3, '스윕 차트 패널 3개(배치 방식별)');
  check((await page.locator('#panel table tbody tr').count()) === 9, '스윕 표 9행');
  await page.locator('#panel').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(outDir, '05-sweep.png'), fullPage: true });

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
  check(subAfter.preset === 'custom' && Math.abs(subAfter.mv - mvBefore) > 1, `변전소 끌어 옮김 → 22.9kV 회로 ${Math.round(mvBefore)} → ${Math.round(subAfter.mv)} m`);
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
  await page.locator('#site-coords-box summary').click();
  await page.fill('#f-site-coords', '0, 0\n900, 0\n900, 500\n0, 500');
  await page.locator('#site-coords-box button', { hasText: '좌표 적용' }).click();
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
  check((await page.locator('#f-inverter-placement .seg-b').count()) === 2, '센트럴에서는 배치 선택지가 2개');

  // 시나리오 복제 · 이름 · 삭제
  await page.locator('.scn-act', { hasText: '복제' }).click();
  await page.waitForTimeout(500);
  check((await page.locator('.scn-tab').count()) === 4, '시나리오 복제');
  await page.locator('.scn-act', { hasText: '이름' }).click();
  await page.fill('#scn-rename', '검토안 X');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  check(/검토안 X/.test(await page.locator('.scn-tab.on').innerText()), '시나리오 이름 바꾸기');
  await page.reload();
  await page.waitForSelector('.kpi');
  await page.waitForTimeout(400);
  check((await page.locator('.scn-tab').count()) === 4 && /검토안 X/.test(await page.locator('.scn-tab.on').innerText()), '새로고침 후에도 시나리오 유지(브라우저 저장)');
  await page.locator('.scn-act', { hasText: '삭제' }).click();
  await page.locator('.scn-act', { hasText: '삭제 확인' }).click();
  await page.waitForTimeout(400);
  check((await page.locator('.scn-tab').count()) === 3, '시나리오 삭제(두 번 눌러 확인)');

  // 내보내기 → 불러오기
  await page.locator('#data-menu > summary').click();
  await page.locator('#data-menu button', { hasText: '내보내기' }).click();
  await page.waitForTimeout(200);
  const json = await page.inputValue('#data-json');
  check(json.includes('pv-cable-planner') && JSON.parse(json).scenarios.length === 3, '시나리오 텍스트 내보내기');
  await page.locator('#data-menu button', { hasText: '불러오기' }).first().click();
  await page.waitForTimeout(900);
  check((await page.locator('.scn-tab').count()) === 6, '텍스트에서 시나리오 불러오기');
  await page.locator('#data-menu button', { hasText: '예시로 초기화' }).click();
  await page.locator('#data-menu button', { hasText: '모든 시나리오를 지우고' }).click();
  await page.waitForTimeout(600);
  check((await page.locator('.scn-tab').count()) === 3, '예시로 초기화');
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
