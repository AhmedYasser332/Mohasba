import { IsoDateSchema } from '@/domain/types';
import { ServiceError } from '@/server/errors';
import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  UpsertWeeklyReflectionSchema,
  listWeeklyReflections,
  upsertWeeklyReflection,
} from '@/server/services/reflections-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/reflections',
      requireCsrf: false,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const url = new URL(request.url);
      const fromRaw = url.searchParams.get('from');
      const toRaw = url.searchParams.get('to');
      let fromIso: string | null = null;
      let toIso: string | null = null;

      if (fromRaw) {
        const p = IsoDateSchema.safeParse(fromRaw);
        if (!p.success) {
          throw new ServiceError(400, 'VALIDATION_ERROR', 'Invalid from date.');
        }
        fromIso = p.data;
      }
      if (toRaw) {
        const p = IsoDateSchema.safeParse(toRaw);
        if (!p.success) {
          throw new ServiceError(400, 'VALIDATION_ERROR', 'Invalid to date.');
        }
        toIso = p.data;
      }

      const reflections = await listWeeklyReflections({
        supabase,
        userId: user.id,
        fromIso,
        toIso,
      });

      return jsonOk({ reflections }, { requestId });
    },
  );
}

export async function PUT(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/reflections',
      requireCsrf: true,
      requireJsonContentType: true,
      affectsWidgetSnapshot: false,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const parsed = await parseJsonBody(
        request,
        UpsertWeeklyReflectionSchema,
        requestId,
        { maxBytes: 12_288 },
      );
      if (!parsed.ok) return parsed.response;

      const result = await upsertWeeklyReflection({
        supabase,
        userId: user.id,
        input: parsed.data,
      });
      return jsonOk({ ok: true, ...result }, { requestId });
    },
  );
}
