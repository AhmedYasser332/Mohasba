import { z } from 'zod';
import { requireOwner } from '@/server/access/guard';
import { ServiceError } from '@/server/errors';
import { jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { createOwnerPasswordResetToken } from '@/server/services/owner-service';

export const dynamic = 'force-dynamic';

const UuidSchema = z.string().uuid();

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/owner/users/[id]/reset-token',
      requireCsrf: true,
      requireJsonContentType: false,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const denied = requireOwner(user, requestId);
      if (denied) return denied;

      const { id } = await context.params;
      if (!UuidSchema.safeParse(id).success) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Invalid user id UUID.',
        );
      }

      const result = await createOwnerPasswordResetToken({
        supabase,
        config,
        ownerUserId: user.id,
        targetUserId: id,
        requestOrigin: new URL(request.url).origin,
        requestId,
      });

      return jsonOk(result, { requestId });
    },
  );
}
