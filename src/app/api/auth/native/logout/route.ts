import { jsonError, jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { revokeUserDevice } from '@/server/services/auth/device-token-service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/auth/native/logout',
      requireCsrf: false,
      requireJsonContentType: false,
      allowOutdatedClient: true,
    },
    async ({ requestId, supabase, user }) => {
      if (user.authMode !== 'bearer' || !user.deviceTokenId) {
        return jsonError({
          status: 400,
          code: 'BEARER_REQUIRED',
          message: 'Native logout requires a Bearer device token.',
          requestId,
        });
      }

      await revokeUserDevice({
        supabase,
        userId: user.id,
        deviceId: user.deviceTokenId,
        requestId,
      });

      return jsonOk({ ok: true }, { requestId });
    },
  );
}
