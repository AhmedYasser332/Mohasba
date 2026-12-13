import { jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { listUserDevices } from '@/server/services/auth/device-token-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/auth/native/devices',
      requireCsrf: false,
    },
    async ({ requestId, supabase, user }) => {
      const devices = await listUserDevices({
        supabase,
        userId: user.id,
        currentDeviceTokenId: user.deviceTokenId ?? null,
        currentSessionVersion: user.sessionVersion,
      });
      return jsonOk({ devices }, { requestId });
    },
  );
}
