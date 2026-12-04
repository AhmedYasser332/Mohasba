import { z } from 'zod';
import { SyncMutationSchema } from '@/domain/types';
import { jsonError, jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { processSyncBatch } from '@/server/services/sync-service';

export const dynamic = 'force-dynamic';

const SyncRequestSchema = z.object({
  device_id: z.string().uuid(),
  expected_user_id: z.string().uuid().optional(),
  expected_workspace_epoch: z.number().int().min(1).optional(),
  mutations: z.array(SyncMutationSchema).min(1).max(50),
});

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/sync',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const body = await parseJsonBody(request, SyncRequestSchema, requestId);
      if (!body.ok) {
        return body.response;
      }

      if (
        body.data.expected_user_id !== undefined &&
        body.data.expected_user_id !== user.id
      ) {
        return jsonError({
          status: 409,
          code: 'USER_MISMATCH',
          message: 'Active session belongs to a different account.',
          requestId,
        });
      }

      const result = await processSyncBatch({
        supabase,
        userId: user.id,
        deviceId: body.data.device_id,
        mutations: body.data.mutations,
        expectedWorkspaceEpoch: body.data.expected_workspace_epoch,
        requestId,
      });

      return jsonOk(result, { requestId });
    },
  );
}
