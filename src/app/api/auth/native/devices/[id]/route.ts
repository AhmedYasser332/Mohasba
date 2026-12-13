import { z } from 'zod';
import { ServiceError } from '@/server/errors';
import { jsonError, jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { revokeUserDevice } from '@/server/services/auth/device-token-service';

export const dynamic = 'force-dynamic';

const UuidSchema = z.string().uuid();

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/auth/native/devices/[id]',
      requireCsrf: true,
      requireJsonContentType: false,
      allowOutdatedClient: true,
    },
    async ({ requestId, supabase, user }) => {
      const { id } = await context.params;
      if (!UuidSchema.safeParse(id).success) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Invalid device id UUID.',
        );
      }

      const revoked = await revokeUserDevice({
        supabase,
        userId: user.id,
        deviceId: id,
        requestId,
      });

      if (!revoked) {
        return jsonError({
          status: 404,
          code: 'NOT_FOUND',
          message: 'Device session not found or already revoked.',
          requestId,
        });
      }

      return jsonOk({ ok: true, revoked_id: id }, { requestId });
    },
  );
}
