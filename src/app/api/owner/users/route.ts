import { jsonOk } from '@/server/http/response';
import { handleOwnerAppRoute } from '@/server/http/route-handler';
import { listOwnerUsers } from '@/server/services/owner-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleOwnerAppRoute(
    req,
    { route: '/api/owner/users' },
    async ({ req: request, requestId, config, supabase }) => {
      const url = new URL(request.url);
      const q = url.searchParams.get('q')?.trim() || null;
      const rawStatus = url.searchParams.get('status')?.trim().toLowerCase();
      const status =
        rawStatus === 'active' || rawStatus === 'suspended' ? rawStatus : 'all';
      const rawPage = Number(url.searchParams.get('page') ?? '1');
      const rawLimit = Number(url.searchParams.get('limit') ?? '50');
      const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
      const limit =
        Number.isFinite(rawLimit) && rawLimit >= 1
          ? Math.min(100, Math.floor(rawLimit))
          : 50;

      const result = await listOwnerUsers({
        supabase,
        config,
        q,
        status,
        page,
        limit,
      });
      return jsonOk(result, { requestId });
    },
  );
}
