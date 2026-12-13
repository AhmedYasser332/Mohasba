import { z } from 'zod';
import { ServiceError } from '@/server/errors';
import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  UpdateAlarmRuleInputSchema,
  deleteAlarmRule,
  updateAlarmRule,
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
      route: '/api/alarm-rules/[id]',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const { id } = await context.params;
      if (!UuidSchema.safeParse(id).success) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Invalid alarm rule id UUID.',
        );
      }

      const body = await parseJsonBody(
        request,
        UpdateAlarmRuleInputSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await updateAlarmRule({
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
      route: '/api/alarm-rules/[id]',
      requireCsrf: true,
      requireJsonContentType: false,
    },
    async ({ requestId, supabase, user }) => {
      const { id } = await context.params;
      if (!UuidSchema.safeParse(id).success) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Invalid alarm rule id UUID.',
        );
      }

      const result = await deleteAlarmRule({
        supabase,
        userId: user.id,
        id,
        requestId,
      });

      return jsonOk(result, { requestId });
    },
  );
}
