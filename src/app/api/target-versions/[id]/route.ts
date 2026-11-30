import { z } from 'zod';
import { ServiceError } from '@/server/errors';
import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  UpdateTargetVersionInputSchema,
  deleteTargetVersion,
  updateTargetVersion,
} from '@/server/services/crud-service';

export const dynamic = 'force-dynamic';

const UuidSchema = z.string().uuid();

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/target-versions/[id]',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const { id } = await context.params;
      if (!UuidSchema.safeParse(id).success) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Invalid target_version id UUID.',
        );
      }

      const body = await parseJsonBody(
        request,
        UpdateTargetVersionInputSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await updateTargetVersion({
        supabase,
        userId: user.id,
        id,
        patch: body.data,
        requestId,
      });

      return jsonOk(result, { requestId });
    },
  );
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/target-versions/[id]',
      requireCsrf: true,
      requireJsonContentType: false,
    },
    async ({ requestId, supabase, user }) => {
      const { id } = await context.params;
      if (!UuidSchema.safeParse(id).success) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Invalid target_version id UUID.',
        );
      }

      const result = await deleteTargetVersion({
        supabase,
        userId: user.id,
        id,
        requestId,
      });

      return jsonOk(result, { requestId });
    },
  );
}
