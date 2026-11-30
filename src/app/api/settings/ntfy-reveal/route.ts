import { jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { revealNtfyTopicUrl } from '@/server/services/ntfy-dispatcher';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/settings/ntfy-reveal',
      requireCsrf: true,
      requireJsonContentType: false,
    },
    async ({ requestId, supabase, user }) => {
      const result = await revealNtfyTopicUrl(supabase, user.id);
      return jsonOk(result, {
        requestId,
        headers: { 'cache-control': 'no-store' },
      });
    },
  );
}
