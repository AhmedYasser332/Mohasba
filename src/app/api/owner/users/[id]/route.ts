import { z } from 'zod';
import { ServiceError } from '@/server/errors';
import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleOwnerAppRoute } from '@/server/http/route-handler';
import {
  DeleteOwnerUserSchema,
  UpdateOwnerUserSchema,
  deleteOwnerUser,
  updateOwnerUser,
} from '@/server/services/owner-service';

export const dynamic = 'force-dynamic';

const UuidSchema = z.string().uuid();

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handleOwnerAppRoute(
    req,
    {
      route: '/api/owner/users/[id]',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const { id } = await context.params;
      if (!UuidSchema.safeParse(id).success) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Invalid user id UUID.',
        );
      }

      const body = await parseJsonBody(
        request,
        UpdateOwnerUserSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await updateOwnerUser({
        supabase,
        config,
        ownerUserId: user.id,
        targetUserId: id,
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
  return handleOwnerAppRoute(
    req,
    {
      route: '/api/owner/users/[id]',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const { id } = await context.params;
      if (!UuidSchema.safeParse(id).success) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Invalid user id UUID.',
        );
      }

      const body = await parseJsonBody(
        request,
        DeleteOwnerUserSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await deleteOwnerUser({
        supabase,
        ownerUserId: user.id,
        targetUserId: id,
        confirmUsername: body.data.confirm_username,
        requestId,
      });

      return jsonOk(result, { requestId });
    },
  );
}
