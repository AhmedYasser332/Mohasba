import { z } from 'zod';
import { ServiceError } from '@/server/errors';
import {
  jsonOk,
  parseDeleteForceFlag,
  parseJsonBody,
} from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  UpdatePeriodInputSchema,
  deletePeriod,
  updatePeriod,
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
      route: '/api/periods/[id]',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const { id } = await context.params;
      if (!UuidSchema.safeParse(id).success) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Invalid period id UUID.',
        );
      }

      const body = await parseJsonBody(
        request,
        UpdatePeriodInputSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await updatePeriod({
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
      route: '/api/periods/[id]',
      requireCsrf: true,
      requireJsonContentType: false,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const { id } = await context.params;
      if (!UuidSchema.safeParse(id).success) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Invalid period id UUID.',
        );
      }

      const force = await parseDeleteForceFlag(request);

      const result = await deletePeriod({
        supabase,
        userId: user.id,
        id,
        force,
        requestId,
      });

      return jsonOk(result, { requestId });
    },
  );
}
