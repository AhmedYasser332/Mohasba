import { POST as loginPost } from '@/app/api/auth/login/route';
import { POST as registerPost } from '@/app/api/auth/register/route';
import type { AuthUser } from '@/domain/auth-rules';
import { loadTestEnv } from './load-env';

export const TEST_ORIGIN = 'http://localhost:3000';
export const TEST_SESSION_SECRET =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
export const TEST_INVITE_CODE = 'TEST-INVITE-2026';
export const TEST_CRON_SECRET = 'test-cron-secret-0123456789abcdef';

export interface EnvSnapshot {
  NODE_ENV: string | undefined;
  SESSION_SECRET: string | undefined;
  INVITE_CODE: string | undefined;
  CRON_SECRET: string | undefined;
  APP_URL: string | undefined;
  APP_PASSCODE: string | undefined;
  ALLOW_UNAUTHENTICATED: string | undefined;
  NTFY_TOPIC_URL: string | undefined;
}

export function snapshotEnv(): EnvSnapshot {
  loadTestEnv();
  return {
    NODE_ENV: process.env.NODE_ENV,
    SESSION_SECRET: process.env.SESSION_SECRET,
    INVITE_CODE: process.env.INVITE_CODE,
    CRON_SECRET: process.env.CRON_SECRET,
    APP_URL: process.env.APP_URL,
    APP_PASSCODE: process.env.APP_PASSCODE,
    ALLOW_UNAUTHENTICATED: process.env.ALLOW_UNAUTHENTICATED,
    NTFY_TOPIC_URL: process.env.NTFY_TOPIC_URL,
  };
}

export function restoreEnv(snap: EnvSnapshot): void {
  const keys: Array<keyof EnvSnapshot> = [
    'NODE_ENV',
    'SESSION_SECRET',
    'INVITE_CODE',
    'CRON_SECRET',
    'APP_URL',
    'APP_PASSCODE',
    'ALLOW_UNAUTHENTICATED',
    'NTFY_TOPIC_URL',
  ];
  const env = process.env as Record<string, string | undefined>;
  for (const k of keys) {
    if (snap[k] === undefined) {
      delete env[k];
    } else {
      env[k] = snap[k];
    }
  }
}

export function configureMultiUserTestEnv(): void {
  loadTestEnv();
  const env = process.env as Record<string, string | undefined>;
  env.NODE_ENV = 'test';
  env.APP_URL = TEST_ORIGIN;
  env.SESSION_SECRET = TEST_SESSION_SECRET;
  env.INVITE_CODE = TEST_INVITE_CODE;
  env.CRON_SECRET = TEST_CRON_SECRET;
  delete env.APP_PASSCODE;
  delete env.ALLOW_UNAUTHENTICATED;
  delete env.NTFY_TOPIC_URL;
}

export function makeGetRequest(
  pathAndQuery: string,
  extraHeaders?: Record<string, string>,
): Request {
  return new Request(`${TEST_ORIGIN}${pathAndQuery}`, {
    method: 'GET',
    headers: {
      ...(extraHeaders ?? {}),
    },
  });
}

export function makeJsonRequest(
  pathAndQuery: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Request {
  return new Request(`${TEST_ORIGIN}${pathAndQuery}`, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: TEST_ORIGIN,
      ...(extraHeaders ?? {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

export function makeAuthedGetRequest(
  pathAndQuery: string,
  cookie: string,
  extraHeaders?: Record<string, string>,
): Request {
  return makeGetRequest(pathAndQuery, {
    cookie,
    ...(extraHeaders ?? {}),
  });
}

export function makeAuthedJsonRequest(
  pathAndQuery: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  cookie: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Request {
  return makeJsonRequest(pathAndQuery, method, body, {
    cookie,
    ...(extraHeaders ?? {}),
  });
}

export function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) {
    throw new Error('Expected Set-Cookie header to be present');
  }
  const firstPart = setCookieHeader.split(';')[0]?.trim();
  if (!firstPart) {
    throw new Error('Invalid Set-Cookie header');
  }
  return firstPart;
}

export async function registerTestUser(
  username = 'testuser',
  password = 'password123',
  inviteCode = TEST_INVITE_CODE,
  extraHeaders?: Record<string, string>,
): Promise<{ user: AuthUser; cookie: string }> {
  const res = await registerPost(
    makeJsonRequest(
      '/api/auth/register',
      'POST',
      {
        username,
        password,
        invite_code: inviteCode,
      },
      extraHeaders,
    ),
  );
  if (res.status !== 201) {
    const text = await res.text();
    throw new Error(
      `registerTestUser(${username}) failed with ${res.status}: ${text}`,
    );
  }
  const body = (await res.json()) as { user: AuthUser };
  const cookie = extractCookiePair(res.headers.get('set-cookie'));
  return { user: body.user, cookie };
}

export async function loginTestUser(
  username: string,
  password: string,
  extraHeaders?: Record<string, string>,
): Promise<{ user: AuthUser; cookie: string }> {
  const res = await loginPost(
    makeJsonRequest(
      '/api/auth/login',
      'POST',
      { username, password },
      extraHeaders,
    ),
  );
  if (res.status !== 200) {
    const text = await res.text();
    throw new Error(
      `loginTestUser(${username}) failed with ${res.status}: ${text}`,
    );
  }
  const body = (await res.json()) as { user: AuthUser };
  const cookie = extractCookiePair(res.headers.get('set-cookie'));
  return { user: body.user, cookie };
}
