import { jsonError, jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { unlinkGoogleAccount } from '@/server/services/auth-service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/auth/google/unlink',
      requireCsrf: true,
      requireJsonContentType: false,
    },
    async ({ requestId, config, supabase, user }) => {
      const result = await unlinkGoogleAccount({
        supabase,
        config,
        user,
        requestId,
      });

      if (!result.ok) {
        return jsonError({
          status: result.status,
          code: result.code,
          message: result.message,
          requestId,
        });
      }

      return jsonOk({ ok: true, user: result.user }, { requestId });
    },
  );
}
