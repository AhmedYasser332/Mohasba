import { z } from 'zod';
import {
  SyncMutationSchema,
  type SyncMutation,
  type SyncResultItem,
} from '@/domain/types';
import { jsonError, jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { processSyncBatch } from '@/server/services/sync-service';

export const dynamic = 'force-dynamic';

const SyncEnvelopeSchema = z.object({
  device_id: z.string().uuid(),
  expected_user_id: z.string().uuid().optional(),
  expected_workspace_epoch: z.number().int().min(1).optional(),
  mutations: z.array(z.unknown()).min(1).max(50),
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
      const body = await parseJsonBody(request, SyncEnvelopeSchema, requestId);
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

      // Per-mutation validation isolation (REL-11): one invalid mutation never
      // poisons the other valid mutations in the same batch into attention_needed.
      const validMutations: SyncMutation[] = [];
      const validIndices: number[] = [];
      const mergedResults: Array<SyncResultItem | null> = new Array(
        body.data.mutations.length,
      ).fill(null);

      for (let i = 0; i < body.data.mutations.length; i += 1) {
        const raw = body.data.mutations[i];
        const parsed = SyncMutationSchema.safeParse(raw);
        if (parsed.success) {
          validMutations.push(parsed.data);
          validIndices.push(i);
        } else {
          const rawId =
            raw &&
            typeof raw === 'object' &&
            typeof (raw as Record<string, unknown>).mutation_id === 'string'
              ? String((raw as Record<string, unknown>).mutation_id)
              : `invalid-${i}`;
          const firstIssue = parsed.error.issues[0];
          const reason = firstIssue
            ? `${firstIssue.path.join('.') || 'mutation'}: ${firstIssue.message}`
            : 'Invalid sync mutation payload.';
          mergedResults[i] = {
            mutation_id: rawId,
            outcome: 'rejected',
            error: reason,
          };
        }
      }

      if (validMutations.length === 0) {
        return jsonOk(
          {
            server_now: new Date().toISOString(),
            results: mergedResults.filter((r): r is SyncResultItem => r !== null),
          },
          { requestId },
        );
      }

      const result = await processSyncBatch({
        supabase,
        userId: user.id,
        deviceId: body.data.device_id,
        mutations: validMutations,
        expectedWorkspaceEpoch: body.data.expected_workspace_epoch,
        requestId,
      });

      for (let j = 0; j < validIndices.length; j += 1) {
        const slot = validIndices[j]!;
        mergedResults[slot] = result.results[j] ?? {
          mutation_id: validMutations[j]!.mutation_id,
          outcome: 'rejected',
          error: 'Missing sync outcome',
        };
      }

      return jsonOk(
        {
          server_now: result.server_now,
          results: mergedResults.filter((r): r is SyncResultItem => r !== null),
        },
        { requestId },
      );
    },
  );
}
