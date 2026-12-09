import type { SupabaseClient } from '@supabase/supabase-js';
import {
  checkRateLimitBucket,
  hashRateLimitInput,
  RATE_LIMIT_POLICIES,
  recordRateLimitFailure,
} from '../../access/guard';
import type { RuntimeConfig } from '../../config';
import { fetchAppSettingsWithNtfySecrets } from '../../db/normalizers';
import { ServiceError } from '../../errors';
import { validateNtfyTopicUrlWithDns } from '../../security/ntfy-url';
import { pinnedHttpsPost } from '../../security/ssrf';
import type { DnsLookupFn } from '../web-push-service';
import type { NtfyRevealResult, NtfyTestResult } from './cron-types';

export async function revealNtfyTopicUrl(
  supabase: SupabaseClient,
  userId: string,
): Promise<NtfyRevealResult> {
  const { ntfyTopicUrlDb } = await fetchAppSettingsWithNtfySecrets(
    supabase,
    userId,
  );

  if (ntfyTopicUrlDb) {
    return { url: ntfyTopicUrlDb, source: 'db' };
  }

  throw new ServiceError(
    400,
    'NTFY_NOT_CONFIGURED',
    'ntfy topic URL is not configured for this account.',
  );
}

export async function sendTestNtfy(
  config: RuntimeConfig,
  supabase: SupabaseClient,
  userId: string,
  fetchImpl?: typeof fetch,
  dnsLookupImpl?: DnsLookupFn,
): Promise<NtfyTestResult> {
  const nowMs = Date.now();
  const rateBucketKey = await hashRateLimitInput(
    `ntfy-test:${userId}`,
    config.sessionSecret,
  );
  const bucket = await checkRateLimitBucket(supabase, rateBucketKey, nowMs);
  if (bucket.locked) {
    const retryAfterSec = Math.max(1, bucket.retryAfterSec);
    throw new ServiceError(
      429,
      'RATE_LIMITED',
      'Too many test ntfy requests. Please wait before trying again.',
      { retry_after_sec: retryAfterSec },
      { 'Retry-After': String(retryAfterSec) },
    );
  }

  const { ntfyTopicUrlDb, ntfyAccessTokenDb } =
    await fetchAppSettingsWithNtfySecrets(supabase, userId);

  if (!ntfyTopicUrlDb) {
    throw new ServiceError(
      400,
      'NTFY_NOT_CONFIGURED',
      'ntfy topic URL is not configured for this account.',
    );
  }

  const urlCheck = await validateNtfyTopicUrlWithDns(
    ntfyTopicUrlDb,
    dnsLookupImpl,
  );
  if (!urlCheck.ok) {
    throw new ServiceError(400, 'VALIDATION_ERROR', urlCheck.reason);
  }

  await recordRateLimitFailure(
    supabase,
    rateBucketKey,
    RATE_LIMIT_POLICIES.ntfyTestUser,
    nowMs,
  );

  const clickUrl = config.appUrl
    ? `${config.appUrl.replace(/\/+$/, '')}/?view=settings`
    : undefined;

  const headers: Record<string, string> = {
    Title: 'Mohasba Tracker - Test Notification',
    Tags: 'mosque',
  };
  if (clickUrl) {
    headers.Click = clickUrl;
  }
  if (ntfyAccessTokenDb) {
    headers.Authorization = `Bearer ${ntfyAccessTokenDb}`;
  }

  try {
    if (fetchImpl && fetchImpl !== fetch) {
      const res = await fetchImpl(urlCheck.url, {
        method: 'POST',
        headers,
        body: 'تنبيه تجريبي من جدول المحاسبة — الاتصال يعمل بنجاح.',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      return { ok: res.ok, status: res.status };
    }

    const res = await pinnedHttpsPost({
      url: urlCheck.url,
      resolved: urlCheck.resolved,
      headers,
      body: 'تنبيه تجريبي من جدول المحاسبة — الاتصال يعمل بنجاح.',
      timeoutMs: 5000,
    });
    return { ok: res.ok, status: res.status };
  } catch {
    throw new ServiceError(
      502,
      'NTFY_DISPATCH_FAILED',
      'Failed sending ntfy test notification. Please verify the topic URL and server connectivity.',
    );
  }
}
