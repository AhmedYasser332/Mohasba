import { z } from 'zod';
import { ServiceError } from '@/server/errors';
import { jsonOk } from '@/server/http/response';
import { handleOwnerAppRoute } from '@/server/http/route-handler';
import { ownerSignoutAllUser } from '@/server/services/owner-service';

export const dynamic = 'force-dynamic';

const UuidSchema = z.string().uuid();

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handleOwnerAppRoute(
    req,
    {
      route: '/api/owner/users/[id]/signout-all',
      requireCsrf: true,
      requireJsonContentType: false,
    },
    async ({ requestId, supabase, user }) => {
      const { id } = await context.params;
      if (!UuidSchema.safeParse(id).success) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Invalid user id UUID.',
        );
      }

      const result = await ownerSignoutAllUser({
        supabase,
        ownerUserId: user.id,
        targetUserId: id,
        requestId,
      });

      return jsonOk(result, { requestId });
    },
  );
}
