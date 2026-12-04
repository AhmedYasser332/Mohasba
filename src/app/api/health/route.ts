import { APP_VERSION } from '@/domain/changelog';
import { getRequestId, jsonOk } from '@/server/http/response';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const requestId = getRequestId(req);
  return jsonOk({ ok: true, app_version: APP_VERSION }, { requestId });
}
