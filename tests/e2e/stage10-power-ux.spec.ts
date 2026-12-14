import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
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
const SCREENSHOT_DIR = process.env.STAGE10_POWER_QA_DIR || '';
let serverProcess: ChildProcess | null = null;

async function waitForHealth(url: string, timeoutMs = 25_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // retry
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

async function maybeShot(page: Page, name: string) {
  if (!SCREENSHOT_DIR) return;
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({
    path: path.join(SCREENSHOT_DIR, `${name}.png`),
    fullPage: false,
  });
}

test.describe('Stage 10 Power UX: Icons, Group Done All, Prev/Next + Save All, Multi-Period, Effective Disabled Days, Inset Settings, Normal-Day Badge & Spotlight Tour', () => {
  test.setTimeout(180_000);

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
    await resetTestDb();
  });

  test('verifies all Stage 10 Power UX features on Desktop 1440x900 and Mobile 360x780', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });

    const { userId } = await registerViaAuthGate(page, {
      username: 'power_ux_user',
    });
    const ACTION_IDS = Object.fromEntries(
      Object.entries(RAW_STARTER_PACK_ACTION_IDS).map(([k, v]) => [
        k,
        scopedId(userId, v),
      ]),
    ) as typeof RAW_STARTER_PACK_ACTION_IDS;
    const PERIOD_IDS = Object.fromEntries(
      Object.entries(RAW_STARTER_PACK_PERIOD_IDS).map(([k, v]) => [
        k,
        scopedId(userId, v),
      ]),
    ) as typeof RAW_STARTER_PACK_PERIOD_IDS;

    // 1. Seed starter pack keeping tutorial auto-open enabled
    await seedStarterPackViaBrowser(page, { keepTutorialOpen: true });
    consoleErrors.length = 0;
    pageErrors.length = 0;

    // =========================================================================
    // (1) Live Spotlight Onboarding Tutorial auto-triggers once + navigation + skip/finish
    // =========================================================================
    const tourOverlay = page.getByTestId('onboarding-tutorial-overlay');
    await expect(tourOverlay).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId('tutorial-step-counter')).toContainText('1');
    await maybeShot(page, '01-desktop-tutorial-step1');

    await page.getByTestId('tutorial-next-btn').click();
    await expect(page.getByTestId('tutorial-step-counter')).toContainText('2');
    await page.getByTestId('tutorial-next-btn').click();
    await expect(page.getByTestId('tutorial-step-counter')).toContainText('3');
    await maybeShot(page, '02-desktop-tutorial-step3-spotlight');

    await page.getByTestId('tutorial-skip-btn').click();
    await expect(tourOverlay).toBeHidden();

    // Wait briefly for optimistic tutorial_completed_at PATCH, then reload -> must NOT auto-open again
    await page.waitForTimeout(800);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(700);
    await expect(tourOverlay).toBeHidden();

    // =========================================================================
    // (2) Group-level "تم الكل" in Now View (DAILY_GROUP)
    // =========================================================================
    await page.getByRole('tab', { name: 'الأذكار اليومية' }).click();
    const groupDoneBtn = page.getByTestId(
      `bulk-group-done-${PERIOD_IDS.GROUP_ADHKAR}`,
    );
    await expect(groupDoneBtn).toBeVisible();
    await expect(groupDoneBtn).toBeEnabled();
    await maybeShot(page, '03-desktop-now-group-done');
    await groupDoneBtn.click();
    await expect(groupDoneBtn).toBeDisabled({ timeout: 5_000 });
    await expect(groupDoneBtn).toHaveAttribute('aria-busy', 'false', {
      timeout: 5_000,
    });
    // Undo via Ctrl+Z restores eligibility
    await page.keyboard.press('Control+KeyZ');
    await expect(groupDoneBtn).toBeEnabled({ timeout: 5_000 });

    // =========================================================================
    // (3) Weekly Table: Normal-Day badge visible by default, toggleable in Settings
    // =========================================================================
    await page.getByRole('button', { name: 'الجدول الأسبوعي' }).click();
    const normalDayBadge = page.getByTestId(
      `normal-day-badge-${ACTION_IDS.FAJR_SUNNAH}`,
    );
    await expect(normalDayBadge).toBeVisible({ timeout: 8_000 });
    await maybeShot(page, '04-desktop-week-normal-day-badge');

    // =========================================================================
    // (4) Settings: Inset Grouped Cards, new toggles, replay tutorial button
    // =========================================================================
    await page.getByRole('button', { name: 'الإعدادات' }).click();
    await expect(page.getByTestId('settings-nav-group-core')).toBeVisible();
    await expect(page.getByTestId('settings-nav-group-system')).toBeVisible();
    await page.getByTestId('settings-drawer-general-advanced-trigger').click();
    await expect(page.getByTestId('pref-show-normal-day-badge')).toBeVisible();
    await expect(
      page.getByTestId('pref-exclude-multi-bound-bulk-done'),
    ).toBeVisible();
    await expect(page.getByTestId('replay-tutorial-btn')).toBeVisible();
    await maybeShot(page, '05-desktop-settings-inset-groups');

    // Toggle off Normal-Day badge optimistically -> check Week view immediately
    await page.getByTestId('pref-show-normal-day-badge').click();
    await page.getByRole('button', { name: 'الجدول الأسبوعي' }).click();
    await expect(normalDayBadge).toHaveCount(0);

    // Toggle it back on
    await page.getByRole('button', { name: 'الإعدادات' }).click();
    await page.getByTestId('settings-drawer-general-advanced-trigger').click();
    await page.getByTestId('pref-show-normal-day-badge').click();

    // =========================================================================
    // (5) Settings -> Actions: 5 icon-only buttons, Prev/Next nav, Unsaved Drafts + Save All,
    //     Multi-period chips, Effective-from disabled days
    // =========================================================================
    await page.getByTestId('settings-nav-actions').click();
    await page.getByTestId('actions-expand-all-btn').click();
    await maybeShot(page, '06-desktop-settings-actions-icons');

    // Open Edit modal on a DAILY_GROUP action (e.g. ADHKAR_MORNING)
    const editBtn = page.getByTestId(`action-edit-${ACTION_IDS.ADHKAR_MORNING}`);
    await expect(editBtn).toBeVisible();
    await editBtn.click();

    const dialog = page.locator('dialog.app-dialog[open]');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('dialog-nav-next')).toBeVisible();
    await expect(dialog.getByTestId('dialog-nav-prev')).toBeVisible();
    await expect(dialog.getByTestId('dialog-nav-counter')).toBeVisible();

    // Select two prayer periods for multi-period binding (الصبح + الظهر)
    const fajrChip = dialog.getByRole('button', { name: 'الفجر', exact: true });
    const dhuhrChip = dialog.getByRole('button', { name: 'الظهر', exact: true });
    if (await fajrChip.isVisible()) await fajrChip.click();
    if (await dhuhrChip.isVisible()) await dhuhrChip.click();

    // Toggle a disabled weekday -> verify effective-from date input appears
    await dialog.getByRole('button', { name: 'الخميس', exact: true }).click();
    await expect(
      dialog.getByTestId('disabled-days-effective-from-input'),
    ).toBeVisible();
    await expect(
      dialog.getByTestId('disabled-days-from-start-checkbox'),
    ).toBeVisible();
    await maybeShot(page, '07-desktop-action-edit-multi-period');

    // Navigate to Next action WITHOUT saving -> should preserve unsaved draft!
    await dialog.getByTestId('dialog-nav-next').click();
    await dialog.getByRole('button', { name: 'إغلاق' }).click();
    await expect(dialog).toBeHidden();

    // Outside row must show amber unsaved badge + Save All bar
    await expect(
      page.getByTestId(`action-unsaved-badge-${ACTION_IDS.ADHKAR_MORNING}`),
    ).toBeVisible();
    const saveAllBtn = page.getByTestId('actions-save-all-btn');
    await expect(saveAllBtn).toBeVisible();
    await maybeShot(page, '08-desktop-actions-unsaved-save-all');

    // Click Save All -> clears immediately (0ms optimistic!)
    await saveAllBtn.click();
    await expect(saveAllBtn).toBeHidden();
    await expect(
      page.getByTestId(`action-unsaved-badge-${ACTION_IDS.ADHKAR_MORNING}`),
    ).toHaveCount(0);

    // =========================================================================
    // (6) Mobile 360x780 Parity: Zero Overflow + Replay Tutorial + Settings + Now Group Done
    // =========================================================================
    await page.waitForTimeout(800);
    await page.setViewportSize({ width: 360, height: 780 });
    await assertNoHorizontalOverflow(page, 'Mobile 360px Settings Actions');
    await maybeShot(page, '09-mobile-settings-actions');

    await page.getByTestId('settings-nav-general').click();
    await assertNoHorizontalOverflow(page, 'Mobile 360px Settings General');
    await maybeShot(page, '10-mobile-settings-general');

    // Replay tutorial from Settings on Mobile 360px
    await page.getByTestId('replay-tutorial-btn').click();
    await expect(tourOverlay).toBeVisible();
    await assertNoHorizontalOverflow(page, 'Mobile 360px Tutorial Step 1');
    await maybeShot(page, '11-mobile-tutorial-step1');

    // Advance to step 2 (spotlighting mobile bottom nav -> sheet flips cleanly!)
    await page.getByTestId('tutorial-next-btn').click();
    await assertNoHorizontalOverflow(page, 'Mobile 360px Tutorial Step 2');
    await maybeShot(page, '12-mobile-tutorial-step2-nav');

    await page.getByTestId('tutorial-skip-btn').click();
    await expect(tourOverlay).toBeHidden();

    // Check Now View Mobile 360px + Group Done button
    await page.locator('.mobile-nav').getByRole('button', { name: 'الآن' }).click();
    await page.getByRole('tab', { name: 'الأذكار اليومية' }).click();
    await expect(groupDoneBtn).toBeVisible();
    await assertNoHorizontalOverflow(page, 'Mobile 360px Now Group Done');
    await maybeShot(page, '13-mobile-now-group-done');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
