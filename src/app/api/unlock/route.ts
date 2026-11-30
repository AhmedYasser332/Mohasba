import { jsonError } from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/unlock',
      requireAuth: false,
      requireCsrf: true,
      requireJsonContentType: false,
    },
    async ({ requestId }) =>
      jsonError({
        status: 410,
        code: 'LEGACY_AUTH_RETIRED',
        message: 'Passcode unlock has been retired. Use POST /api/auth/login.',
        requestId,
      }),
  );
}
