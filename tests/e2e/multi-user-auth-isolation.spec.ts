import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { STARTER_PACK_ACTION_IDS } from '../../src/domain/starter-pack';
import {
  buildE2eServerEnv,
  loginViaAuthGate,
  registerViaAuthGate,
  scopedId,
} from '../helpers/e2e-auth';
import { loadTestEnv } from '../helpers/load-env';
import { resetTestDb } from '../helpers/reset-test-db';
import { seedStarterPackViaBrowser } from '../helpers/seed-starter-e2e';

loadTestEnv();

const PORT = 3108;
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

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${label}: scrollWidth (${metrics.scrollWidth}) > clientWidth (${metrics.clientWidth})`,
  ).toBeLessThanOrEqual(metrics.clientWidth);
}

async function readAllIdbCounts(page: Page) {
  return page.evaluate(async () => {
    const req = indexedDB.open('mohasba-db', 1);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const countStore = (name: string) =>
      new Promise<number>((resolve, reject) => {
        const tx = db.transaction(name, 'readonly');
        const r = tx.objectStore(name).count();
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    const counts = {
      snapshot: await countStore('snapshot'),
      logs: await countStore('logs'),
      outbox: await countStore('outbox'),
      meta: await countStore('meta'),
    };
    db.close();
    return counts;
  });
}

test.describe('Multi-User Auth Gate, Same-Browser Isolation, Offline Stay-Unlocked & Password Rotation', () => {
  test.setTimeout(150_000);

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

  test('verifies AuthGate Desktop/Mobile 360px layout, user_alpha -> logout wipe -> user_beta zero-leak isolation, offline persistence & password change', async ({
    page,
    context,
  }) => {
    // 1. Verify AuthGate Desktop 1440px & Mobile 360px parity (0 overflow, >=44px tap targets on both tabs)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.reload({ waitUntil: 'networkidle' });

    await expect(page.getByTestId('auth-gate')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'AuthGate Desktop 1440 Login');
    await page.getByTestId('auth-tab-register').click();
    await assertNoHorizontalOverflow(page, 'AuthGate Desktop 1440 Register');

    await page.setViewportSize({ width: 360, height: 780 });
    await assertNoHorizontalOverflow(page, 'AuthGate Mobile 360 Register');
    const registerTabBox = await page.getByTestId('auth-tab-register').boundingBox();
    const submitBtnBox = await page.getByTestId('auth-submit-btn').boundingBox();
    expect(registerTabBox && registerTabBox.height >= 44).toBe(true);
    expect(submitBtnBox && submitBtnBox.height >= 44).toBe(true);

    await page.getByTestId('auth-tab-login').click();
    await assertNoHorizontalOverflow(page, 'AuthGate Mobile 360 Login');

    // Back to Desktop 1440px -> register user_alpha
    await page.setViewportSize({ width: 1440, height: 900 });
    const alpha = await registerViaAuthGate(page, {
      username: 'user_alpha',
      password: 'password123',
    });

    await seedStarterPackViaBrowser(page);
    await expect(page.locator('.desktop-rail')).toContainText('@user_alpha');

    // user_alpha logs FAJR_FARD DONE and waits for sync
    await page.getByRole('tab', { name: 'الفجر' }).click();
    const alphaFajrBtn = page
      .getByTestId(`now-action-${scopedId(alpha.userId, STARTER_PACK_ACTION_IDS.FAJR_FARD)}`)
      .getByRole('button', { name: /تسجيل تم للعمل/ });
    await alphaFajrBtn.click();
    await expect(alphaFajrBtn).toHaveClass(/active-done/);
    await expect(page.getByTestId('sync-badge-btn')).toHaveAttribute(
      'data-sync',
      'synced',
      { timeout: 10_000 },
    );

    // user_alpha signs out -> AuthGate returns, cookie cleared, 4 IDB stores wiped to 0
    await page
      .locator('.desktop-rail')
      .getByRole('button', { name: 'تسجيل الخروج' })
      .click();
    await expect(page.getByTestId('auth-gate')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.day-strip')).toHaveCount(0);

    const wipedCounts = await readAllIdbCounts(page);
    expect(wipedCounts).toEqual({ snapshot: 0, logs: 0, outbox: 0, meta: 0 });

    // 2. Register user_beta on the SAME browser -> sees clean onboarding wizard (zero leak from user_alpha!)
    const beta = await registerViaAuthGate(page, {
      username: 'user_beta',
      password: 'password123',
    });
    expect(beta.userId).not.toBe(alpha.userId);

    // user_beta onboards with the SAME Starter Pack cleanly (zero UUID collision)
    await seedStarterPackViaBrowser(page);
    await expect(page.locator('.desktop-rail')).toContainText('@user_beta');
    await expect(page.locator('.desktop-rail')).not.toContainText('@user_alpha');

    // Verify user_beta's FAJR_FARD is NOT marked done (no leak from user_alpha!)
    await page.getByRole('tab', { name: 'الفجر' }).click();
    const betaFajrBtn = page
      .getByTestId(`now-action-${scopedId(beta.userId, STARTER_PACK_ACTION_IDS.FAJR_FARD)}`)
      .getByRole('button', { name: /تسجيل تم للعمل/ });
    await expect(betaFajrBtn).not.toHaveClass(/active-done/);

    // user_beta logs FAJR_SUNNAH DONE and syncs
    const betaSunnahBtn = page
      .getByTestId(`now-action-${scopedId(beta.userId, STARTER_PACK_ACTION_IDS.FAJR_SUNNAH)}`)
      .getByRole('button', { name: /تسجيل تم للعمل/ });
    await betaSunnahBtn.click();
    await expect(betaSunnahBtn).toHaveClass(/active-done/);
    await expect(page.getByTestId('sync-badge-btn')).toHaveAttribute(
      'data-sync',
      'synced',
      { timeout: 10_000 },
    );

    // 3. Go OFFLINE -> reload -> user_beta stays unlocked offline with their data intact
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('auth-gate')).toHaveCount(0);
    await expect(page.locator('.desktop-rail')).toContainText('@user_beta');
    await page.getByRole('tab', { name: 'الفجر' }).click();
    await expect(
      page
        .getByTestId(`now-action-${scopedId(beta.userId, STARTER_PACK_ACTION_IDS.FAJR_SUNNAH)}`)
        .getByRole('button', { name: /تسجيل تم للعمل/ }),
    ).toHaveClass(/active-done/);

    // 4. Back ONLINE -> Settings -> Change Password -> Sign Out -> old pw fails -> new pw succeeds
    await context.setOffline(false);
    await page
      .locator('.desktop-rail')
      .getByRole('button', { name: 'الإعدادات' })
      .click();
    await page.getByTestId('accordion-toggle-backup').click();
    await page.getByTestId('change-password-toggle-btn').click();
    await expect(page.getByTestId('change-password-form')).toBeVisible();

    await page.getByTestId('current-password-input').fill('password123');
    await page.getByTestId('new-password-input').fill('newpass456');
    await page.getByTestId('confirm-new-password-input').fill('newpass456');
    await page.getByTestId('change-password-submit-btn').click();

    await expect(page.getByTestId('change-password-feedback')).toContainText(
      'تم تحديث كلمة المرور',
      { timeout: 10_000 },
    );

    // Sign out
    await page
      .locator('.desktop-rail')
      .getByRole('button', { name: 'تسجيل الخروج' })
      .click();
    await expect(page.getByTestId('auth-gate')).toBeVisible({ timeout: 10_000 });

    // Old password rejected with Arabic error banner
    await page.getByTestId('auth-tab-login').click();
    await page.getByTestId('auth-username-input').fill('user_beta');
    await page.getByTestId('auth-password-input').fill('password123');
    await page.getByTestId('auth-submit-btn').click();
    await expect(page.getByTestId('auth-error-banner')).toBeVisible({
      timeout: 10_000,
    });

    // New password logs in cleanly
    const relogged = await loginViaAuthGate(page, {
      username: 'user_beta',
      password: 'newpass456',
    });
    expect(relogged.userId).toBe(beta.userId);
    await expect(page.locator('.desktop-rail')).toContainText('@user_beta');
  });
});
