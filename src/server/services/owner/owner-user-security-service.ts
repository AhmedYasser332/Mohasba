import type { SupabaseClient } from '@supabase/supabase-js';
import type { RuntimeConfig } from '../../config';
import { ServiceError } from '../../errors';
import { writeAuditLog } from '../../observability/logger';
import { toBase64Url, toHex } from '../../security/encoding';
import { invalidateBearerCacheForUser } from '../auth/device-token-service';
import { writeUserNotification } from '../notifications-service';
import { RESET_TOKEN_TTL_MS } from './owner-schemas';

/**
 * Generates a single-use 30-minute password reset link for an active user.
 * Invalidates prior unused tokens and stores only the SHA-256 hex digest.
 */
export async function createOwnerPasswordResetToken(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ownerUserId: string;
  targetUserId: string;
  requestOrigin: string;
  requestId: string;
}): Promise<{ token: string; reset_url: string; expires_at: string }> {
  const {
    supabase,
    config,
    ownerUserId,
    targetUserId,
    requestOrigin,
    requestId,
  } = params;

  const { data: stateRow } = await supabase
    .from('system_state')
    .select('registration_mode')
    .eq('id', 1)
    .maybeSingle();

  const regMode = String(stateRow?.registration_mode ?? 'invite_only');
  const ownerResetAllowed =
    config.allowOwnerResetTokens !== null &&
    config.allowOwnerResetTokens !== undefined
      ? config.allowOwnerResetTokens
      : regMode !== 'open';
  if (!ownerResetAllowed) {
    throw new ServiceError(
      403,
      'OWNER_RESET_DISABLED',
      'Owner-issued password reset links are disabled in public open-registration mode.',
    );
  }

  const { data: target, error: fetchErr } = await supabase
    .from('users')
    .select('id, username, is_active, password_hash')
    .eq('id', targetUserId)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed to fetch target user: ${fetchErr.message}`);
  }
  if (!target) {
    throw new ServiceError(404, 'USER_NOT_FOUND', 'Target user not found.');
  }
  if (target.is_active !== true) {
    throw new ServiceError(
      400,
      'USER_SUSPENDED',
      'Cannot issue a password reset link for a suspended account.',
    );
  }
  if (String(target.password_hash ?? '') === '!GOOGLE_ONLY!') {
    throw new ServiceError(
      400,
      'GOOGLE_ONLY_ACCOUNT',
      'Cannot issue a password reset link for a Google-only account.',
    );
  }

  const { error: deleteErr } = await supabase
    .from('password_reset_tokens')
    .delete()
    .eq('user_id', targetUserId)
    .is('used_at', null);

  if (deleteErr) {
    throw new Error(
      `Failed to invalidate prior reset tokens: ${deleteErr.message}`,
    );
  }

  const rawBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = toBase64Url(rawBytes);
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(token),
  );
  const tokenHash = toHex(new Uint8Array(digest));
  const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString();

  const { error: insertErr } = await supabase
    .from('password_reset_tokens')
    .insert({
      user_id: targetUserId,
      token_hash: tokenHash,
      created_by: ownerUserId,
      expires_at: expiresAt,
    });

  if (insertErr) {
    throw new Error(
      `Failed to store password reset token: ${insertErr.message}`,
    );
  }

  const username = String(target.username);
  const appBase = (config.appUrl ?? requestOrigin).replace(/\/+$/, '');
  const resetUrl = `${appBase}/#reset_token=${token}&user=${encodeURIComponent(username)}`;

  await writeUserNotification({
    supabase,
    userId: targetUserId,
    kind: 'security',
    title: 'تم إنشاء رابط إعادة تعيين كلمة المرور',
    body: 'أصدر مسؤول الخادم رابطاً مؤقتاً (30 دقيقة) لإعادة تعيين كلمة مرور حسابك. إذا لم تطلب ذلك فغيّر كلمة مرورك فوراً.',
    ctaHref: '/?view=settings&section=account',
    bestEffort: true,
  });

  await Promise.all([
    writeAuditLog(supabase, {
      user_id: ownerUserId,
      level: 'INFO',
      category: 'AUTH',
      event_name: 'owner_user_reset_token_created',
      request_id: requestId,
      entity_type: 'user',
      entity_id: targetUserId,
      summary: 'Owner issued a 30-minute password reset link for a user.',
      context: {
        target_user_id: targetUserId,
        expires_at: expiresAt,
      },
    }),
    writeAuditLog(supabase, {
      user_id: targetUserId,
      level: 'WARN',
      category: 'AUTH',
      event_name: 'owner_reset_token_issued_for_account',
      request_id: requestId,
      entity_type: 'user',
      entity_id: targetUserId,
      summary: 'A 30-minute password reset link was issued by the server owner.',
      context: { expires_at: expiresAt },
    }),
  ]);

  return {
    token,
    reset_url: resetUrl,
    expires_at: expiresAt,
  };
}

/**
 * Forces sign-out across all devices for a target user by bumping `session_version`,
 * deleting all `push_subscriptions`, and writing a security bell notification.
 */
export async function ownerSignoutAllUser(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  targetUserId: string;
  requestId: string;
}): Promise<{ ok: true; user_id: string; session_version: number }> {
  const { supabase, ownerUserId, targetUserId, requestId } = params;

  const { data: target, error: fetchErr } = await supabase
    .from('users')
    .select('id, session_version')
    .eq('id', targetUserId)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed to fetch target user: ${fetchErr.message}`);
  }
  if (!target) {
    throw new ServiceError(404, 'USER_NOT_FOUND', 'Target user not found.');
  }

  const currentVersion = Number(target.session_version ?? 1);
  const nextVersion = currentVersion + 1;

  const { data: updated, error: updateErr } = await supabase
    .from('users')
    .update({ session_version: nextVersion })
    .eq('id', targetUserId)
    .eq('session_version', currentVersion)
    .select('id, session_version')
    .maybeSingle();

  if (updateErr) {
    throw new Error(`Failed to bump user session_version: ${updateErr.message}`);
  }
  if (!updated) {
    throw new ServiceError(
      409,
      'CONFLICT',
      'User session version changed concurrently; please retry.',
    );
  }

  invalidateBearerCacheForUser(targetUserId);

  const { error: deviceRevokeErr } = await supabase
    .from('device_tokens')
    .update({
      revoked_at: new Date().toISOString(),
      fcm_token: null,
      fcm_token_updated_at: null,
    })
    .eq('user_id', targetUserId)
    .is('revoked_at', null);

  if (deviceRevokeErr) {
    throw new Error(
      `Failed to revoke target user device tokens: ${deviceRevokeErr.message}`,
    );
  }

  const { error: pushErr } = await supabase
    .from('push_subscriptions')
    .delete()
    .eq('user_id', targetUserId);

  if (pushErr) {
    throw new Error(
      `Failed to delete target user push subscriptions: ${pushErr.message}`,
    );
  }

  await supabase
    .from('password_reset_tokens')
    .delete()
    .eq('user_id', targetUserId)
    .is('used_at', null);

  await writeUserNotification({
    supabase,
    userId: targetUserId,
    kind: 'security',
    title: 'تم تسجيل الخروج من جميع الأجهزة',
    body: 'تم إنهاء جميع جلساتك النشطة من قِبل مسؤول السيرفر. يرجى تسجيل الدخول مجدداً.',
    ctaHref: '/?view=settings&section=account',
    bestEffort: true,
  });

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'owner_user_signout_all',
    request_id: requestId,
    entity_type: 'user',
    entity_id: targetUserId,
    summary: 'Owner forced sign-out on all devices for a user.',
    context: {
      target_user_id: targetUserId,
      new_session_version: nextVersion,
    },
  });

  return {
    ok: true,
    user_id: targetUserId,
    session_version: nextVersion,
  };
}
