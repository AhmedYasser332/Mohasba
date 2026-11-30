import { expect, type Page } from '@playwright/test';
import { deriveUserScopedUuid } from '../../src/domain/uuid-scope';

export const E2E_SESSION_SECRET =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
export const E2E_INVITE_CODE = 'E2E-INVITE-2026';

export function buildE2eServerEnv(baseUrl: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
    APP_URL: baseUrl,
    SESSION_SECRET: process.env.SESSION_SECRET?.trim() || E2E_SESSION_SECRET,
    INVITE_CODE: process.env.INVITE_CODE?.trim() || E2E_INVITE_CODE,
  };
  delete env.APP_PASSCODE;
  delete env.ALLOW_UNAUTHENTICATED;
  return env;
}

export function scopedId(userId: string, canonicalId: string): string {
  return deriveUserScopedUuid(userId, canonicalId);
}

export async function registerViaAuthGate(
  page: Page,
  opts: {
    username: string;
    password?: string;
    inviteCode?: string;
  },
): Promise<{ userId: string; username: string }> {
  const password = opts.password ?? 'password123';
  const inviteCode =
    opts.inviteCode ?? (process.env.INVITE_CODE?.trim() || E2E_INVITE_CODE);

  const authGate = page.getByTestId('auth-gate');
  await expect(authGate).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('auth-tab-register').click();
  await page.getByTestId('auth-username-input').fill(opts.username);
  await page.getByTestId('auth-password-input').fill(password);
  await page.getByTestId('auth-confirm-password-input').fill(password);
  await page.getByTestId('auth-invite-input').fill(inviteCode);

  const [res] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().includes('/api/auth/register') &&
        r.request().method() === 'POST',
    ),
    page.getByTestId('auth-submit-btn').click(),
  ]);

  expect(res.status()).toBe(201);
  const body = (await res.json()) as {
    ok: boolean;
    user: { id: string; username: string };
  };
  await expect(authGate).toBeHidden({ timeout: 15_000 });
  return { userId: body.user.id, username: body.user.username };
}

export async function loginViaAuthGate(
  page: Page,
  opts: {
    username: string;
    password: string;
  },
): Promise<{ userId: string; username: string }> {
  const authGate = page.getByTestId('auth-gate');
  await expect(authGate).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('auth-tab-login').click();
  await page.getByTestId('auth-username-input').fill(opts.username);
  await page.getByTestId('auth-password-input').fill(opts.password);

  const [res] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().includes('/api/auth/login') &&
        r.request().method() === 'POST',
    ),
    page.getByTestId('auth-submit-btn').click(),
  ]);

  expect(res.status()).toBe(200);
  const body = (await res.json()) as {
    ok: boolean;
    user: { id: string; username: string };
  };
  await expect(authGate).toBeHidden({ timeout: 15_000 });
  return { userId: body.user.id, username: body.user.username };
}
