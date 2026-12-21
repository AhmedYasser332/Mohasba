#!/usr/bin/env node
/**
 * Generates crisp, pixel-perfect Arabic RTL PNG previews for the two Android
 * Jetpack Glance widgets (`4x2` Quick-Log & `2x2` Compact Status) into
 * `android/app/src/main/res/drawable-nodpi/` using Playwright + the bundled
 * Readex Pro variable font so launcher pickers (MIUI/HyperOS, OneUI, Pixel)
 * display authentic Al-Mizan previews on all Android 7–16 devices.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const outDir = path.join(root, 'android', 'app', 'src', 'main', 'res', 'drawable-nodpi');
fs.mkdirSync(outDir, { recursive: true });

const arabicFontPath = path.join(
  root,
  'node_modules',
  '@fontsource-variable',
  'readex-pro',
  'files',
  'readex-pro-arabic-wght-normal.woff2',
);
const latinFontPath = path.join(
  root,
  'node_modules',
  '@fontsource-variable',
  'readex-pro',
  'files',
  'readex-pro-latin-wght-normal.woff2',
);

const arabicFontB64 = fs.existsSync(arabicFontPath)
  ? fs.readFileSync(arabicFontPath).toString('base64')
  : '';
const latinFontB64 = fs.existsSync(latinFontPath)
  ? fs.readFileSync(latinFontPath).toString('base64')
  : '';

const baseCss = `
  @font-face {
    font-family: 'ReadexProPreview';
    src: url(data:font/woff2;base64,${arabicFontB64}) format('woff2');
    font-weight: 200 700;
    font-style: normal;
  }
  @font-face {
    font-family: 'ReadexProPreview';
    src: url(data:font/woff2;base64,${latinFontB64}) format('woff2');
    font-weight: 200 700;
    font-style: normal;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%;
    height: 100%;
    background: transparent;
    font-family: 'ReadexProPreview', 'Segoe UI', Tahoma, sans-serif;
    direction: rtl;
    -webkit-font-smoothing: antialiased;
  }
  .nums { font-variant-numeric: tabular-nums; direction: ltr; unicode-bidi: isolate; }
`;

const quickLogHtml = `<!doctype html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8"><style>
  ${baseCss}
  body { display: flex; align-items: stretch; justify-content: stretch; padding: 8px; }
  .card {
    flex: 1;
    background: #202020;
    border: 1.5px solid #303436;
    border-radius: 22px;
    padding: 13px 16px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    color: #E3E3E3;
    box-shadow: 0 10px 24px rgba(0, 0, 0, 0.32);
  }
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-shrink: 0;
  }
  .title { font-size: 19px; font-weight: 700; color: #F0F2F2; line-height: 1.2; }
  .hijri { font-size: 12.5px; color: #9E9E9E; margin-top: 2px; }
  .header-left { display: flex; align-items: center; gap: 10px; }
  .timer { font-size: 17px; font-weight: 700; color: #5BB5AB; letter-spacing: 0.02em; }
  .refresh {
    width: 40px; height: 40px; border-radius: 11px;
    background: #2A2D2E; color: #5BB5AB;
    display: flex; align-items: center; justify-content: center;
    font-size: 20px; font-weight: 700;
    flex-shrink: 0;
  }
  .progress-track {
    width: 100%; height: 4px; border-radius: 99px;
    background: #2E3234; overflow: hidden;
    flex-shrink: 0;
  }
  .progress-fill {
    width: 40%; height: 100%; border-radius: 99px;
    background: #5BB5AB;
  }
  .bulk-btn {
    width: 100%;
    height: 36px;
    border-radius: 11px;
    background: #155E63;
    color: #FFFFFF;
    font-size: 14px;
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .list { display: flex; flex-direction: column; gap: 6px; flex: 1; justify-content: space-between; min-height: 0; }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 5px 10px;
    border-radius: 11px;
    background: #272A2B;
  }
  .row-info { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .row-title { font-size: 15px; font-weight: 500; color: #EAEAEA; }
  .row-sub { font-size: 11.5px; color: #9E9E9E; }
  .row-actions { display: flex; align-items: center; gap: 8px; }
  .pct-btn {
    width: 40px; height: 36px; border-radius: 9px;
    background: #2A2926; color: #E5B567;
    display: flex; align-items: center; justify-content: center;
    font-size: 15px; font-weight: 700;
  }
  .done-btn {
    width: 48px; height: 36px; border-radius: 9px;
    background: #1B3437; color: #5BB5AB;
    display: flex; align-items: center; justify-content: center;
    font-size: 18px; font-weight: 700;
  }
</style></head>
<body>
  <div class="card">
    <div class="header">
      <div>
        <div class="title">الصباح</div>
        <div class="hijri">٨ رجب ١٤٤٨ هـ · 2 / 5</div>
      </div>
      <div class="header-left">
        <div class="timer nums">04:48</div>
        <div class="refresh">↻</div>
      </div>
    </div>
    <div class="progress-track"><div class="progress-fill"></div></div>
    <div class="bulk-btn">✓ تم الكل (3)</div>
    <div class="list">
      <div class="row">
        <div class="row-info">
          <div class="row-title">أذكار الصباح</div>
          <div class="row-sub">3 أذكار</div>
        </div>
        <div class="row-actions">
          <div class="done-btn">✓</div>
        </div>
      </div>
      <div class="row">
        <div class="row-info">
          <div class="row-title">ورد القرآن</div>
          <div class="row-sub">20 دقيقة</div>
        </div>
        <div class="row-actions">
          <div class="pct-btn">%</div>
          <div class="done-btn">✓</div>
        </div>
      </div>
      <div class="row">
        <div class="row-info">
          <div class="row-title">ركعتا الضحى</div>
          <div class="row-sub">مسجد</div>
        </div>
        <div class="row-actions">
          <div class="done-btn">✓</div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;

const compactStatusHtml = `<!doctype html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8"><style>
  ${baseCss}
  body { display: flex; align-items: stretch; justify-content: stretch; padding: 8px; }
  .card {
    flex: 1;
    background: #202020;
    border: 1.5px solid #303436;
    border-radius: 26px;
    padding: 16px 18px 20px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    color: #E3E3E3;
    text-align: center;
    box-shadow: 0 10px 24px rgba(0, 0, 0, 0.32);
  }
  .top-row {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .hijri { font-size: 14px; color: #9EA6AA; }
  .refresh-sm {
    width: 36px; height: 36px; border-radius: 10px;
    background: #2A2D2E; color: #5BB5AB;
    display: flex; align-items: center; justify-content: center;
    font-size: 18px; font-weight: 700;
  }
  .body-center {
    width: 100%;
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
  }
  .title { font-size: 22px; font-weight: 700; color: #F0F2F2; }
  .pill {
    width: 100%;
    padding: 10px 14px;
    border-radius: 12px;
    background: #1B3437;
    color: #5BB5AB;
    font-size: 18px;
    font-weight: 700;
  }
  .timer {
    font-size: 24px;
    font-weight: 700;
    color: #5BB5AB;
    letter-spacing: 0.03em;
    margin-top: 2px;
  }
  .hint {
    font-size: 13px;
    color: #848C90;
  }
</style></head>
<body>
  <div class="card">
    <div class="top-row">
      <div class="hijri">٨ رجب ١٤٤٨ هـ</div>
      <div class="refresh-sm">↻</div>
    </div>
    <div class="body-center">
      <div class="title">الحالة الحالية</div>
      <div class="pill">متبقي 3 · 2/5</div>
      <div class="timer nums">04:48:25</div>
      <div class="hint">وضع الخصوصية</div>
    </div>
  </div>
</body>
</html>`;

const browser = await chromium.launch({ headless: true });
try {
  const ctx = await browser.newContext({ deviceScaleFactor: 2 });
  const page = await ctx.newPage();

  await page.setViewportSize({ width: 520, height: 320 });
  await page.setContent(quickLogHtml, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const quickOut = path.join(outDir, 'widget_preview_quick_log.png');
  await page.screenshot({ path: quickOut, omitBackground: true });

  await page.setViewportSize({ width: 320, height: 320 });
  await page.setContent(compactStatusHtml, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const compactOut = path.join(outDir, 'widget_preview_compact_status.png');
  await page.screenshot({ path: compactOut, omitBackground: true });

  console.log('Generated widget previews:', quickOut, compactOut);
} finally {
  await browser.close();
}
