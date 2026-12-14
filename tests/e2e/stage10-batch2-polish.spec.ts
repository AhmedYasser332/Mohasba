import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  STARTER_PACK_ACTION_IDS as RAW_STARTER_PACK_ACTION_IDS,
  STARTER_PACK_PERIOD_IDS as RAW_STARTER_PACK_PERIOD_IDS,
} from '../../src/domain/starter-pack';
import { loadTestEnv } from '../helpers/load-env';
import { resetTestDb } from '../helpers/reset-test-db';
import {
  buildE2eServerEnv,
  registerViaAuthGate,
  scopedId,
} from '../helpers/e2e-auth';
import { seedStarterPackViaBrowser } from '../helpers/seed-starter-e2e';

loadTestEnv();

const PORT = 3107;
const BASE_URL = `http://127.0.0.1:${PORT}`;
let serverProcess: ChildProcess | null = null;

async function waitForHealth(url: string, timeoutMs = 25_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}/api/health`);
}

function killServerProcess(proc: ChildProcess | null): void {
  if (!proc || proc.pid === undefined) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
      stdio: 'ignore',
    });
  } else {
    proc.kill('SIGTERM');
  }
}

async function assertNoHorizontalOverflow(page: Page, contextLabel: string) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${contextLabel}: scrollWidth (${metrics.scrollWidth}) > clientWidth (${metrics.clientWidth})`,
  ).toBeLessThanOrEqual(metrics.clientWidth);
}

test.describe('Stage 10 Batch 2: Observability, Instant Sync, Compact Sync Dot, Smooth Drag, Wrapping, Alt+Arrow Reorder, Dark Mode & Full-Day Now View', () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    await resetTestDb();

    const nextBin = path.resolve(
      process.cwd(),
      'node_modules',
      'next',
      'dist',
      'bin',
      'next',
    );
    serverProcess = spawn(
      process.execPath,
      [nextBin, 'start', '-p', String(PORT), '-H', '127.0.0.1'],
      {
        cwd: process.cwd(),
        env: buildE2eServerEnv(BASE_URL),
        stdio: 'pipe',
      },
    );

    await waitForHealth(BASE_URL);
  });

  test.afterAll(async () => {
    killServerProcess(serverProcess);
    serverProcess = null;
  });

  test('verifies all Batch 2 features across Desktop 1440px and Mobile 360px in Light and Dark mode', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });

    const { userId } = await registerViaAuthGate(page, {
      username: 'batch2_user',
    });
    const STARTER_PACK_ACTION_IDS = Object.fromEntries(
      Object.entries(RAW_STARTER_PACK_ACTION_IDS).map(([k, v]) => [
        k,
        scopedId(userId, v),
      ]),
    ) as typeof RAW_STARTER_PACK_ACTION_IDS;
    const STARTER_PACK_PERIOD_IDS = Object.fromEntries(
      Object.entries(RAW_STARTER_PACK_PERIOD_IDS).map(([k, v]) => [
        k,
        scopedId(userId, v),
      ]),
    ) as typeof RAW_STARTER_PACK_PERIOD_IDS;

    await seedStarterPackViaBrowser(page);
    await expect(page.locator('.day-strip .day-tile')).toHaveCount(7, {
      timeout: 20_000,
    });

    // 1. Server-Timing & X-Request-Id headers on API responses
    const bootstrapTiming = await page.evaluate(async () => {
      const res = await fetch('/api/bootstrap', { credentials: 'same-origin' });
      return {
        status: res.status,
        serverTiming: res.headers.get('server-timing'),
        requestId: res.headers.get('x-request-id'),
      };
    });
    expect(bootstrapTiming.status).toBe(200);
    expect(bootstrapTiming.serverTiming).toContain('total;dur=');
    expect(bootstrapTiming.serverTiming).toContain('db;dur=');
    expect(bootstrapTiming.requestId).toBeTruthy();

    // 2. Compact sync button (no wide text pill) + popover works
    const syncBtn = page.getByTestId('sync-badge-btn');
    await expect(syncBtn).toBeVisible();
    await expect(syncBtn).toHaveAttribute('data-sync', 'synced');
    const syncBox = await syncBtn.boundingBox();
    expect(syncBox).not.toBeNull();
    expect(syncBox!.width).toBeLessThanOrEqual(60);

    await syncBtn.click();
    await expect(page.locator('#sync-popover-panel')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#sync-popover-panel')).toBeHidden();

    // 3. Instant sync (holdMs = 0) + silent Ctrl+Z still works in Now View
    const fajrPill = page.getByRole('tab', { name: 'الفجر' });
    await fajrPill.click();
    const firstNowRow = page.locator('[data-testid^="now-action-"]').first();
    const doneBtn = firstNowRow.locator('button[aria-label^="تسجيل تم"]').first();

    const tapStart = Date.now();
    await doneBtn.click();
    await expect(doneBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(firstNowRow).toHaveClass(/is-done-row/);
    await expect(page.getByTestId('undo-toast')).toBeHidden();
    // Should finish syncing well under 4.5s (previously held for 5s!)
    await expect(syncBtn).toHaveAttribute('data-sync', 'synced', {
      timeout: 4_500,
    });
    expect(Date.now() - tapStart).toBeLessThan(4_500);

    // Ctrl+Z still reverts even AFTER holdMs=0 synced!
    await page.keyboard.press('Control+z');
    await expect(doneBtn).toHaveAttribute('aria-pressed', 'false', {
      timeout: 4_000,
    });
    await expect(syncBtn).toHaveAttribute('data-sync', 'synced', {
      timeout: 5_000,
    });

    // 3b. Batch 3: Completing an entire period shows the architectural period celebration banner
    await page.getByTestId('btn-period-done').click();
    const celebrationBanner = page.getByTestId('celebration-banner');
    await expect(celebrationBanner).toBeVisible({ timeout: 4_000 });
    await expect(celebrationBanner).toHaveAttribute('data-tier', 'period');
    // Undo so Fajr returns to clean state for subsequent checks
    await page.keyboard.press('Control+z');
    await expect(syncBtn).toHaveAttribute('data-sync', 'synced', {
      timeout: 5_000,
    });

    // 3c. Batch 3: Per-occurrence Qadaa Dismissal & Restore flow
    // Mark Quran Wird (qadaa-eligible, in ورد القرآن daily group) as MISSED, then dismiss & restore in Qadaa view
    await page.getByRole('tab', { name: 'ورد القرآن' }).click();
    const quranNowRow = page.getByTestId(
      `now-action-${STARTER_PACK_ACTION_IDS.QURAN_WIRD}`,
    );
    await expect(quranNowRow).toBeVisible();
    await quranNowRow.locator('button[aria-label^="تسجيل فات"]').first().click();
    await expect(syncBtn).toHaveAttribute('data-sync', 'synced', {
      timeout: 5_000,
    });

    await page.goto(`${BASE_URL}/?view=qadaa`);
    const quranDismissBtn = page
      .locator(`[data-testid^="qadaa-dismiss-${STARTER_PACK_ACTION_IDS.QURAN_WIRD}-"]`)
      .first();
    await expect(quranDismissBtn).toBeVisible();
    await quranDismissBtn.click();
    await expect(quranDismissBtn).toBeHidden({ timeout: 5_000 });
    await expect(syncBtn).toHaveAttribute('data-sync', 'synced', {
      timeout: 10_000,
    });

    // Dismissed item appears in Non-Recoverable tab with restore button
    await page.getByRole('tab', { name: /فوات لا يُقضى/ }).click();
    const quranRestoreBtn = page
      .locator(`[data-testid^="qadaa-restore-${STARTER_PACK_ACTION_IDS.QURAN_WIRD}-"]`)
      .first();
    await expect(quranRestoreBtn).toBeVisible();
    await quranRestoreBtn.click();
    await expect(quranRestoreBtn).toBeHidden({ timeout: 5_000 });

    // Restored item returns to Open Qadaa tab
    await page.getByRole('tab', { name: /عليّ قضاؤه/ }).click();
    await expect(
      page
        .locator(`[data-testid^="qadaa-dismiss-${STARTER_PACK_ACTION_IDS.QURAN_WIRD}-"]`)
        .first(),
    ).toBeVisible();
    await page.goto(`${BASE_URL}/?view=now`);

    // 4. Now View "Full Day" Mode + persistence across reload + expired & live highlights
    await page.getByTestId('now-mode-fullday').click();
    const fullDayStack = page.getByTestId('now-fullday-stack');
    await expect(fullDayStack).toBeVisible();
    await expect(
      fullDayStack.locator('[data-testid^="now-period-panel-"]').count(),
    ).resolves.toBeGreaterThanOrEqual(6);

    // Persists across reload
    await page.reload();
    await expect(page.getByTestId('now-fullday-stack')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'Now Full-Day Desktop 1440px');

    // Switch back to single mode
    await page.getByTestId('now-mode-single').click();
    await expect(page.getByTestId('now-fullday-stack')).toBeHidden();

    // 5. Week View: Arabic descender/wrap CSS, smooth multi-select drag, universal Alt+↑/↓ in Standard & One-Glance
    await page.goto(`${BASE_URL}/?view=week`);
    await expect(page.locator('.ledger-table').first()).toBeVisible();

    // Verify group title does not clip descenders and cell-title-text wraps naturally
    const typographyCheck = await page.evaluate(() => {
      const groupTitle = document.querySelector<HTMLElement>('.group-title-text');
      const cellTitle = document.querySelector<HTMLElement>('.cell-title-text');
      return {
        groupOverflow: groupTitle ? getComputedStyle(groupTitle).overflowY : null,
        cellWhiteSpace: cellTitle ? getComputedStyle(cellTitle).whiteSpace : null,
      };
    });
    expect(typographyCheck.groupOverflow).toBe('visible');
    expect(typographyCheck.cellWhiteSpace).toBe('normal');

    // Smooth pointer multi-select drag across a 3x3 block
    const startCell = page.locator('[data-grid-row="0"][data-grid-col="0"]').first();
    const endCell = page.locator('[data-grid-row="2"][data-grid-col="2"]').first();
    const startBox = await startCell.boundingBox();
    const endBox = await endCell.boundingBox();
    expect(startBox && endBox).toBeTruthy();

    await page.mouse.move(
      startBox!.x + startBox!.width / 2,
      startBox!.y + startBox!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      endBox!.x + endBox!.width / 2,
      endBox!.y + endBox!.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();
    await expect(page.locator('button.m-cell.is-grid-selected')).toHaveCount(9);

    // Clear selection cleanly
    await page.keyboard.press('Escape');

    // Verify sidebar nav buttons render enterprise .portal-tooltip with description and live shortcut keycaps on hover
    const settingsNavBtn = page.locator('.rail-nav .nav-btn').last();
    await settingsNavBtn.hover();
    const navTooltip = page.locator('.portal-tooltip');
    await expect(navTooltip).toBeVisible();
    await expect(navTooltip).toContainText('الإعدادات');
    await expect(navTooltip.locator('.portal-tooltip-desc')).toContainText(
      'الإعدادات',
    );
    await expect(navTooltip.locator('.portal-tooltip-kbd')).toHaveText([
      'Alt',
      '5',
    ]);
    await page.keyboard.press('Escape');
    await expect(navTooltip).toHaveCount(0);

    // Drag vertically across action row headers (rows 0 -> 2) selects all 3 rows * 7 days = 21 cells
    const row0TitleBtn = page.locator('tr[data-grid-row="0"] .row-title-btn').first();
    const row2TitleBtn = page.locator('tr[data-grid-row="2"] .row-title-btn').first();
    const row0TitleBox = await row0TitleBtn.boundingBox();
    const row2TitleBox = await row2TitleBtn.boundingBox();
    expect(row0TitleBox && row2TitleBox).toBeTruthy();
    await page.mouse.move(
      row0TitleBox!.x + row0TitleBox!.width / 2,
      row0TitleBox!.y + row0TitleBox!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      row2TitleBox!.x + row2TitleBox!.width / 2,
      row2TitleBox!.y + row2TitleBox!.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();
    await expect(page.locator('button.m-cell.is-grid-selected')).toHaveCount(21);
    await page.keyboard.press('Escape');

    // Alt+ArrowDown from a regular grid cell in Standard Mode reorders row 0 -> row 1
    const firstRowActionBefore = await page
      .locator('tr[data-grid-row="0"]')
      .first()
      .getAttribute('data-dnd-item-id');
    const firstRowTitleBefore = (
      await page.locator('tr[data-grid-row="0"] .cell-title-text').first().innerText()
    ).trim();
    const secondRowActionBefore = await page
      .locator('tr[data-grid-row="1"]')
      .first()
      .getAttribute('data-dnd-item-id');
    expect(firstRowActionBefore).toBeTruthy();
    expect(secondRowActionBefore).toBeTruthy();

    await startCell.focus();
    await page.keyboard.press('Alt+ArrowDown');
    await expect
      .poll(
        () =>
          page
            .locator('tr[data-grid-row="0"]')
            .first()
            .getAttribute('data-dnd-item-id'),
        { timeout: 10_000 },
      )
      .toBe(secondRowActionBefore);

    // Switch to One-Glance Mode: clicking period header selects all 7 days, and Alt+ArrowUp moves row 1 back to row 0 with focus following
    await page.getByRole('tab', { name: 'نظرة واحدة' }).click();
    await expect(page.getByTestId('one-glance-split')).toBeVisible();

    const dhuhrPeriodBtn = page
      .locator('.overview-table-time td.cell-period', { hasText: 'الظهر' })
      .locator('.period-select-btn');
    await dhuhrPeriodBtn.click();
    // Starter Pack الظهر has 5 actions * 7 days = 35 selected cells
    await expect(page.locator('button.m-cell.is-grid-selected')).toHaveCount(35);
    await page.keyboard.press('Escape');

    const row1GlanceCell = page
      .locator('[data-grid-row="1"][data-grid-col="0"]')
      .first();
    await row1GlanceCell.focus();
    await page.keyboard.press('Alt+ArrowUp');
    await expect
      .poll(
        async () =>
          (
            await page
              .locator('tr[data-grid-row="0"] .cell-title-text')
              .first()
              .innerText()
          ).trim(),
        { timeout: 10_000 },
      )
      .toBe(firstRowTitleBefore);
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            document.activeElement?.getAttribute('data-grid-row'),
          ),
        { timeout: 5_000 },
      )
      .toBe('0');

    // Verify order restored in Standard Mode
    await page.getByRole('tab', { name: 'العرض المريح' }).click();
    await expect
      .poll(
        () =>
          page
            .locator('tr[data-grid-row="0"]')
            .first()
            .getAttribute('data-dnd-item-id'),
        { timeout: 8_000 },
      )
      .toBe(firstRowActionBefore);

    // 6. Notion-inspired Dark Mode tokens + Settings Local Diagnostics Panel
    await page.getByTestId('theme-toggle-btn').click();
    const darkBg = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      bg: getComputedStyle(document.body).backgroundColor,
    }));
    expect(darkBg.theme).toBe('dark');
    expect(darkBg.bg).toBe('rgb(25, 25, 25)'); // #191919 Notion warm matte charcoal

    // Open Settings -> verify Celebrations toggle + Backup & Diagnostics
    await page.goto(`${BASE_URL}/?view=settings`);
    const generalNavBtn = page.getByTestId('settings-nav-general');
    await generalNavBtn.click();
    await expect(generalNavBtn).toHaveAttribute('aria-current', 'page');
    const celebrationsToggle = page.getByTestId('pref-celebrations-enabled');
    await expect(celebrationsToggle).toBeVisible();
    await expect(celebrationsToggle).toBeChecked();
    await celebrationsToggle.uncheck();
    await expect(celebrationsToggle).not.toBeChecked();
    await celebrationsToggle.check();
    await expect(celebrationsToggle).toBeChecked();

    const backupNavBtn = page.getByTestId('settings-nav-backup');
    await backupNavBtn.click();
    await expect(backupNavBtn).toHaveAttribute('aria-current', 'page');
    await page.getByTestId('settings-drawer-backup-diagnostics-trigger').click();
    await expect(page.getByTestId('settings-diagnostics-section')).toBeVisible();
    await page.getByTestId('toggle-diagnostics-btn').click();
    await expect(page.getByTestId('copy-diagnostics-btn')).toBeEnabled();
    await assertNoHorizontalOverflow(page, 'Settings Dark Desktop 1440px');

    // 7. Mobile 360px parity check in Dark Mode (Full-Day Now View + Week View)
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto(`${BASE_URL}/?view=now`);
    await page.getByTestId('now-mode-fullday').click();
    await expect(page.getByTestId('now-fullday-stack')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'Now Full-Day Dark Mobile 360px');

    await page.goto(`${BASE_URL}/?view=week`);
    await expect(page.locator('.m-whoop-row').first()).toBeVisible();
    await assertNoHorizontalOverflow(page, 'Week Dark Mobile 360px');

    // Verify starter pack IDs are still intact
    expect(STARTER_PACK_PERIOD_IDS.FAJR).toBeTruthy();
    expect(STARTER_PACK_ACTION_IDS.FAJR_FARD).toBeTruthy();
  });
});
