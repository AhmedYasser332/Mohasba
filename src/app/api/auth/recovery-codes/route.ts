import { z } from 'zod';
import { LoginPasswordSchema } from '@/domain/auth-rules';
import {
  MAX_AUTH_BODY_BYTES,
  jsonError,
  jsonOk,
  parseJsonBody,
} from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { invalidateBearerCacheForDevice } from '@/server/services/auth/device-token-service';
import { regenerateUserRecoveryCodes } from '@/server/services/auth-service';
import {
  buildClearGoogleReauthCookieHeader,
  verifyGoogleReauthFromRequest,
} from '@/server/services/google-oauth';
import { countUnusedRecoveryCodes } from '@/server/services/recovery-codes';

export const dynamic = 'force-dynamic';

const RegenerateBodySchema = z.object({
  current_password: LoginPasswordSchema.optional(),
});

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/auth/recovery-codes',
      requireCsrf: false,
      requireJsonContentType: false,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const [remainingCount, googleReauthActive] = await Promise.all([
        countUnusedRecoveryCodes(supabase, user.id),
        verifyGoogleReauthFromRequest(request, config, user),
      ]);
      return jsonOk(
        {
          ok: true,
          remaining_count: remainingCount,
          google_reauth_active: googleReauthActive,
        },
        { requestId },
      );
    },
  );
}

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/auth/recovery-codes',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const body = await parseJsonBody(request, RegenerateBodySchema, requestId, {
        maxBytes: MAX_AUTH_BODY_BYTES,
      });
      if (!body.ok) {
        return body.response;
      }

      const googleReauthValid = await verifyGoogleReauthFromRequest(
        request,
        config,
        user,
      );

      const result = await regenerateUserRecoveryCodes({
        supabase,
        user,
        currentPassword: body.data.current_password,
        allowGoogleReauthBypass: googleReauthValid,
        requestId,
      });

      if (!result.ok) {
        return jsonError({
          status: result.status,
          code: result.code,
          message: result.message,
          requestId,
          headers: result.headers,
        });
      }

      const headers = new Headers();
      if (googleReauthValid) {
        if (user.authMode === 'bearer' && user.deviceTokenId) {
          // Single-use native Google re-auth: clear DB stamp immediately so it cannot be replayed
          const { error: clearReauthErr } = await supabase
            .from('device_tokens')
            .update({ reauth_verified_until: null })
            .eq('id', user.deviceTokenId)
            .eq('user_id', user.id);
          if (clearReauthErr) {
            throw new Error(
              `Failed clearing native reauth proof: ${clearReauthErr.message}`,
            );
          }
          invalidateBearerCacheForDevice(user.deviceTokenId);
        } else {
          headers.append(
            'Set-Cookie',
            buildClearGoogleReauthCookieHeader(request, config),
          );
        }
      }

      return jsonOk(
        {
          ok: true,
          recovery_codes: result.recoveryCodes,
          remaining_count: result.remainingCount,
        },
        { requestId, headers },
      );
    },
  );
}
