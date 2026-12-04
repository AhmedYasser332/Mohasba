import { z } from 'zod';
import { requireOwner } from '@/server/access/guard';
import { ServiceError } from '@/server/errors';
import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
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
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/owner/users/[id]',
      requireCsrf: true,
      requireJsonContentType: true,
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
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/owner/users/[id]',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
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
