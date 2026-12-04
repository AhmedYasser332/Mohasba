import { z } from 'zod';
import { requireOwner } from '@/server/access/guard';
import { ServiceError } from '@/server/errors';
import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  UpdateAnnouncementSchema,
  deleteOwnerAnnouncement,
  updateOwnerAnnouncement,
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
      route: '/api/owner/announcements/[id]',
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
          'Invalid announcement id UUID.',
        );
      }

      const body = await parseJsonBody(
        request,
        UpdateAnnouncementSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await updateOwnerAnnouncement({
        supabase,
        ownerUserId: user.id,
        announcementId: id,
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
      route: '/api/owner/announcements/[id]',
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
          'Invalid announcement id UUID.',
        );
      }

      const result = await deleteOwnerAnnouncement({
        supabase,
        ownerUserId: user.id,
        announcementId: id,
        requestId,
      });

      return jsonOk(result, { requestId });
    },
  );
}
