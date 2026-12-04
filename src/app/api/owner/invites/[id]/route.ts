import { z } from 'zod';
import { requireOwner } from '@/server/access/guard';
import { ServiceError } from '@/server/errors';
import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  UpdateOwnerInviteSchema,
  deleteOwnerInvite,
  updateOwnerInvite,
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
      route: '/api/owner/invites/[id]',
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
          'Invalid invite id UUID.',
        );
      }

      const body = await parseJsonBody(
        request,
        UpdateOwnerInviteSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await updateOwnerInvite({
        supabase,
        ownerUserId: user.id,
        inviteId: id,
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
      route: '/api/owner/invites/[id]',
      requireCsrf: true,
      requireJsonContentType: false,
    },
    async ({ requestId, supabase, user }) => {
      const denied = requireOwner(user, requestId);
      if (denied) return denied;

      const { id } = await context.params;
      if (!UuidSchema.safeParse(id).success) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Invalid invite id UUID.',
        );
      }

      const result = await deleteOwnerInvite({
        supabase,
        ownerUserId: user.id,
        inviteId: id,
        requestId,
      });

      return jsonOk(result, { requestId });
    },
  );
}
