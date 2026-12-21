import type { SupabaseClient } from '@supabase/supabase-js';
import {
  SESSION_COOKIE_NAME,
  buildSessionSetCookieHeader,
  constantTimeStringEqual,
  createSessionToken,
  parseCookieHeader,
  resolveHashedClientIp,
  verifySessionToken,
} from '../../access/guard';
import type { RuntimeConfig } from '../../config';
import { writeAuditLog } from '../../observability/logger';
import {
  loadAuthSystemPolicy,
  writeSecurityNotification,
} from '../auth-service';
import {
  NATIVE_OAUTH_STATE_PREFIX,
  handleNativeGoogleCallback,
} from './native-oauth-service';
import { exchangeGoogleCodeForProfile } from './google-oauth-client';
import { autoSignupGoogleInOpenMode } from './google-open-autosignup';
import {
  GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS,
  GOOGLE_STATE_COOKIE_NAME,
  buildClearGoogleStateCookieHeader,
  buildGooglePendingSetCookieHeader,
  buildGoogleReauthSetCookieHeader,
  getAppBaseUrl,
  signGooglePendingCookie,
  signGoogleReauthCookie,
  verifyGoogleStateCookie,
} from './google-oauth-cookies';

export async function handleGoogleCallback(params: {
  req: Request;
  requestId: string;
  config: RuntimeConfig;
  supabase: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<Response> {
  const { req, requestId, config, supabase, fetchImpl = fetch } = params;
  const clearStateCookie = buildClearGoogleStateCookieHeader(req, config);
  const appBaseUrl = getAppBaseUrl(config);

  const buildRedirect = (
    location: string,
    extraCookies: readonly string[] = [],
  ): Response => {
    const headers = new Headers({
      Location: location,
      'Cache-Control': 'no-store',
      'X-Request-Id': requestId,
    });
    headers.append('Set-Cookie', clearStateCookie);
    for (const cookie of extraCookies) {
      headers.append('Set-Cookie', cookie);
    }
    return new Response(null, { status: 302, headers });
  };

  // Route native OAuth callbacks (`state` prefixed with `nat_`) directly to DB-backed native handoff
  const earlyUrl = new URL(req.url);
  const earlyState = earlyUrl.searchParams.get('state')?.trim() ?? '';
  if (earlyState.startsWith(NATIVE_OAUTH_STATE_PREFIX)) {
    return handleNativeGoogleCallback({
      req,
      incomingState: earlyState,
      requestId,
      config,
      supabase,
      fetchImpl,
    });
  }

  // Parse state cookie FIRST so even cancelled/error exits respect intent=link redirect target
  const rawStateCookie = parseCookieHeader(
    req.headers.get('cookie'),
    GOOGLE_STATE_COOKIE_NAME,
  );
  const parsedState = rawStateCookie
    ? await verifyGoogleStateCookie(rawStateCookie, config)
    : null;

  const redirectError = (code: string): Response => {
    if (parsedState?.intent === 'link' || parsedState?.intent === 'reauth') {
      return buildRedirect(
        `${appBaseUrl}/?view=settings&section=account&google_error=${encodeURIComponent(code)}`,
      );
    }
    return buildRedirect(`${appBaseUrl}/?auth_error=${encodeURIComponent(code)}`);
  };

  if (!parsedState) {
    return redirectError('google_state_invalid');
  }

  const callbackUrl = new URL(req.url);
  const oauthError = callbackUrl.searchParams.get('error')?.trim();
  if (oauthError) {
    return redirectError('google_cancelled');
  }

  const incomingState = callbackUrl.searchParams.get('state')?.trim() ?? '';
  const code = callbackUrl.searchParams.get('code')?.trim() ?? '';
  if (
    !incomingState ||
    !code ||
    !(await constantTimeStringEqual(incomingState, parsedState.state))
  ) {
    return redirectError('google_state_invalid');
  }

  const exchanged = await exchangeGoogleCodeForProfile({
    config,
    code,
    codeVerifier: parsedState.codeVerifier,
    fetchImpl,
  });

  if (!exchanged.ok) {
    return redirectError(exchanged.errorCode);
  }

  const { profile } = exchanged;
  const nowIso = new Date().toISOString();

  // Branch A: Link Google account to an already-signed-in user
  if (parsedState.intent === 'link') {
    const sessionToken = parseCookieHeader(
      req.headers.get('cookie'),
      SESSION_COOKIE_NAME,
    );
    const session = sessionToken
      ? await verifySessionToken(sessionToken, config)
      : null;

    if (
      !session ||
      !parsedState.expectedUserId ||
      session.userId !== parsedState.expectedUserId ||
      session.sessionVersion !== parsedState.expectedSessionVersion
    ) {
      return redirectError('session_mismatch');
    }

    const { data: userRow, error: userErr } = await supabase
      .from('users')
      .select('id, username, session_version, is_active, google_sub')
      .eq('id', parsedState.expectedUserId)
      .maybeSingle();

    if (
      userErr ||
      !userRow ||
      userRow.is_active !== true ||
      Number(userRow.session_version) !== parsedState.expectedSessionVersion
    ) {
      return redirectError('session_mismatch');
    }

    if (userRow.google_sub && String(userRow.google_sub) !== profile.sub) {
      return redirectError('google_already_linked');
    }

    const { data: existingSubOwner, error: subCheckErr } = await supabase
      .from('users')
      .select('id')
      .eq('google_sub', profile.sub)
      .maybeSingle();

    if (subCheckErr) {
      return redirectError('google_link_failed');
    }
    if (existingSubOwner && String(existingSubOwner.id) !== String(userRow.id)) {
      return redirectError('google_sub_taken');
    }

    const { error: linkErr } = await supabase
      .from('users')
      .update({
        google_sub: profile.sub,
        google_email: profile.email,
        updated_at: nowIso,
      })
      .eq('id', userRow.id);

    if (linkErr) {
      if (linkErr.code === '23505') {
        return redirectError('google_sub_taken');
      }
      return redirectError('google_link_failed');
    }

    await writeSecurityNotification(supabase, {
      userId: String(userRow.id),
      title: 'تم ربط حساب جوجل',
      body: 'تم ربط حسابك بحساب جوجل بنجاح.',
    });

    await writeAuditLog(supabase, {
      user_id: String(userRow.id),
      level: 'INFO',
      category: 'AUTH',
      event_name: 'google_account_linked',
      request_id: requestId,
      summary: `Linked Google account for @${String(userRow.username)}.`,
    });

    return buildRedirect(
      `${appBaseUrl}/?view=settings&section=account&google_linked=1`,
    );
  }

  // Branch A2: Fresh Google Re-Auth proof for sensitive account actions (v2.1.4)
  if (parsedState.intent === 'reauth') {
    const sessionToken = parseCookieHeader(
      req.headers.get('cookie'),
      SESSION_COOKIE_NAME,
    );
    const session = sessionToken
      ? await verifySessionToken(sessionToken, config)
      : null;

    if (
      !session ||
      !parsedState.expectedUserId ||
      session.userId !== parsedState.expectedUserId ||
      session.sessionVersion !== parsedState.expectedSessionVersion
    ) {
      return redirectError('session_mismatch');
    }

    const { data: userRow, error: userErr } = await supabase
      .from('users')
      .select('id, username, session_version, is_active, google_sub')
      .eq('id', parsedState.expectedUserId)
      .maybeSingle();

    if (
      userErr ||
      !userRow ||
      userRow.is_active !== true ||
      Number(userRow.session_version) !== parsedState.expectedSessionVersion
    ) {
      return redirectError('session_mismatch');
    }

    if (!userRow.google_sub || String(userRow.google_sub) !== profile.sub) {
      return redirectError('google_reauth_mismatch');
    }

    const reauthCookieValue = await signGoogleReauthCookie(config, {
      userId: String(userRow.id),
      sessionVersion: Number(userRow.session_version),
      exp: Math.floor(Date.now() / 1000) + GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS,
    });

    await writeAuditLog(supabase, {
      user_id: String(userRow.id),
      level: 'INFO',
      category: 'AUTH',
      event_name: 'google_reauth_succeeded',
      request_id: requestId,
      summary: `Confirmed Google re-auth for @${String(userRow.username)}.`,
    });

    return buildRedirect(
      `${appBaseUrl}/?view=settings&section=account&google_reauth=1`,
      [buildGoogleReauthSetCookieHeader(req, config, reauthCookieValue)],
    );
  }

  // Branch B: Sign-In or New Registration via Google
  const { data: existingUser, error: lookupErr } = await supabase
    .from('users')
    .select('id, username, session_version, is_active, google_email')
    .eq('google_sub', profile.sub)
    .maybeSingle();

  if (lookupErr) {
    return redirectError('google_exchange_failed');
  }

  if (existingUser) {
    if (existingUser.is_active !== true) {
      return redirectError('account_suspended');
    }

    try {
      await supabase
        .from('users')
        .update({
          last_seen_at: nowIso,
          ...(existingUser.google_email !== profile.email
            ? { google_email: profile.email, updated_at: nowIso }
            : {}),
        })
        .eq('id', existingUser.id);
    } catch {
      // best-effort activity update
    }

    const sessionToken = await createSessionToken(config, {
      id: String(existingUser.id),
      sessionVersion: Number(existingUser.session_version ?? 1),
    });

    const reauthCookieValue = await signGoogleReauthCookie(config, {
      userId: String(existingUser.id),
      sessionVersion: Number(existingUser.session_version ?? 1),
      exp: Math.floor(Date.now() / 1000) + GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS,
    });

    await writeAuditLog(supabase, {
      user_id: String(existingUser.id),
      level: 'INFO',
      category: 'AUTH',
      event_name: 'google_login_succeeded',
      request_id: requestId,
      summary: `Account @${String(existingUser.username)} signed in with Google.`,
    });

    return buildRedirect(`${appBaseUrl}/?google_login=1`, [
      buildSessionSetCookieHeader(req, config, sessionToken),
      buildGoogleReauthSetCookieHeader(req, config, reauthCookieValue),
    ]);
  }

  // New user via Google: check registration policy BEFORE provisioning or setting pending cookie
  const policy = await loadAuthSystemPolicy(supabase);
  if (policy.registration_mode === 'closed') {
    return redirectError('registration_closed');
  }
  if (policy.allowed_auth_methods === 'password_only') {
    return redirectError('google_signup_disabled');
  }

  // In `open` registration mode, provision the account in 1 step and sign in immediately
  if (policy.registration_mode === 'open') {
    const ipHash = await resolveHashedClientIp(req, config);
    const provisioned = await autoSignupGoogleInOpenMode({
      supabase,
      config,
      ipHash,
      googleSub: profile.sub,
      googleEmail: profile.email,
      googleName: profile.name,
      requestId,
    });
    if (provisioned.ok) {
      const reauthCookieValue = await signGoogleReauthCookie(config, {
        userId: provisioned.user.id,
        sessionVersion: provisioned.sessionVersion,
        exp:
          Math.floor(Date.now() / 1000) + GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS,
      });
      return buildRedirect(`${appBaseUrl}/?google_login=1`, [
        buildSessionSetCookieHeader(req, config, provisioned.token),
        buildGoogleReauthSetCookieHeader(req, config, reauthCookieValue),
      ]);
    }
    if (provisioned.code === 'REGISTRATION_DISABLED') {
      return redirectError('registration_closed');
    }
    if (provisioned.code === 'AUTH_METHOD_NOT_ALLOWED') {
      return redirectError('google_signup_disabled');
    }
    if (provisioned.code === 'RATE_LIMITED') {
      return redirectError('rate_limited');
    }
    if (provisioned.code === 'USER_LIMIT_REACHED') {
      return redirectError('user_limit_reached');
    }
    if (provisioned.code === 'ACCOUNT_SUSPENDED') {
      return redirectError('account_suspended');
    }
    // Fall back to pending signup form if username allocation failed transiently
  }

  const pendingValue = await signGooglePendingCookie(config, {
    googleSub: profile.sub,
    email: profile.email,
    suggestedDisplayName: profile.name,
    inviteCode: parsedState.inviteCode,
    exp: Math.floor(Date.now() / 1000) + GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS,
  });

  return buildRedirect(`${appBaseUrl}/?google_signup=1`, [
    buildGooglePendingSetCookieHeader(req, config, pendingValue),
  ]);
}
