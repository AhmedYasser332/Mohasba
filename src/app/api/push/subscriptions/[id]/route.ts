import { z } from 'zod';
import { ServiceError } from '@/server/errors';
import { jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { deleteUserPushSubscriptionById } from '@/server/services/web-push-service';

export const dynamic = 'force-dynamic';

const UuidSchema = z.string().uuid();

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/push/subscriptions/[id]',
      requireCsrf: true,
      requireJsonContentType: false,
    },
    async ({ requestId, supabase, user }) => {
      const { id } = await context.params;
      if (!UuidSchema.safeParse(id).success) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Invalid push subscription id UUID.',
        );
      }

      const result = await deleteUserPushSubscriptionById({
        supabase,
        userId: user.id,
        subscriptionId: id,
      });

      return jsonOk(result, { requestId });
    },
  );
}
