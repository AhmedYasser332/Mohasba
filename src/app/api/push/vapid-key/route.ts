import { isWebPushConfigured } from '@/server/config';
import { jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/push/vapid-key',
    },
    async ({ requestId, config }) => {
      const configured = isWebPushConfigured(config);
      return jsonOk(
        {
          configured,
          public_key: configured ? config.vapidPublicKey : null,
        },
        { requestId },
      );
    },
  );
}
