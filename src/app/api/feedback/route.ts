import { FeedbackSubmissionSchema } from '@/domain/feedback';
import { resolveHashedClientIp } from '@/server/access/guard';
import { jsonError, jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { listUserFeedbackReports } from '@/server/services/feedback-inbox-service';
import { isFeedbackConfigured } from '@/server/config';
import {
  FEEDBACK_MAX_IMAGE_BYTES,
  detectValidatedImageMagic,
  submitUserFeedback,
  type ValidatedFeedbackImage,
} from '@/server/services/feedback-service';
import { getLiveRuntimeLimits } from '@/server/services/runtime-policy-cache';

export const dynamic = 'force-dynamic';

const MAX_JSON_FEEDBACK_BYTES = 16_384;
const HARD_MULTIPART_CAP_BYTES = 7 * 1024 * 1024;

async function readBoundedBytes(
  req: Request,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false }> {
  const contentLength = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { ok: false };
  }
  const reader = req.body?.getReader();
  if (!reader) {
    return { ok: true, bytes: new Uint8Array(0) };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // ignore cancel error
      }
      return { ok: false };
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, bytes: merged };
}

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/feedback',
      requireCsrf: false,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const url = new URL(request.url);
      const page = Number(url.searchParams.get('page') ?? '1');
      const limit = Number(url.searchParams.get('limit') ?? '25');
      const result = await listUserFeedbackReports({
        supabase,
        config,
        userId: user.id,
        page: Number.isFinite(page) ? page : 1,
        limit: Number.isFinite(limit) ? limit : 25,
      });
      return jsonOk(result, { requestId });
    },
  );
}

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/feedback',
      requireCsrf: true,
      requireJsonContentType: false,
      affectsWidgetSnapshot: false,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
      const isJson = contentType.includes('application/json');
      const isMultipart = contentType.includes('multipart/form-data');

      if (!isJson && !isMultipart) {
        return jsonError({
          status: 415,
          code: 'UNSUPPORTED_MEDIA_TYPE',
          message: 'Expected application/json or multipart/form-data.',
          requestId,
        });
      }

      const { limits } = await getLiveRuntimeLimits({ supabase, config });
      if (!limits.feedback_enabled || !isFeedbackConfigured(config)) {
        return jsonError({
          status: 503,
          code: limits.feedback_enabled
            ? 'FEEDBACK_NOT_CONFIGURED'
            : 'FEEDBACK_DISABLED',
          message: limits.feedback_enabled
            ? 'خدمة استقبال البلاغات غير مُعدّة على هذا الخادم حالياً.'
            : 'تم إيقاف استقبال البلاغات مؤقتاً من إعدادات الخادم.',
          requestId,
        });
      }
      let rawPayloadObj: unknown = null;
      const validatedImages: ValidatedFeedbackImage[] = [];

      if (isJson) {
        const buf = await readBoundedBytes(request, MAX_JSON_FEEDBACK_BYTES);
        if (!buf.ok) {
          return jsonError({
            status: 413,
            code: 'PAYLOAD_TOO_LARGE',
            message: 'حجم البلاغ يتجاوز الحد المسموح.',
            requestId,
          });
        }
        try {
          rawPayloadObj = JSON.parse(new TextDecoder().decode(buf.bytes));
        } catch {
          return jsonError({
            status: 400,
            code: 'INVALID_JSON',
            message: 'تعذر قراءة بيانات البلاغ.',
            requestId,
          });
        }
      } else {
        const dynamicCap = Math.min(
          HARD_MULTIPART_CAP_BYTES,
          Math.max(1, limits.feedback_max_images) * FEEDBACK_MAX_IMAGE_BYTES +
            64 * 1024,
        );
        const buf = await readBoundedBytes(request, dynamicCap);
        if (!buf.ok) {
          return jsonError({
            status: 413,
            code: 'PAYLOAD_TOO_LARGE',
            message: 'حجم الصور المرفقة يتجاوز الحد المسموح — قلل عدد الصور أو حجمها.',
            requestId,
          });
        }

        let formData: FormData;
        try {
          formData = await new Response(buf.bytes as BodyInit, {
            headers: {
              'content-type': request.headers.get('content-type') ?? '',
            },
          }).formData();
        } catch {
          return jsonError({
            status: 400,
            code: 'INVALID_MULTIPART',
            message: 'تعذر قراءة الملفات المرفقة.',
            requestId,
          });
        }

        const payloadField = formData.get('payload');
        if (typeof payloadField !== 'string' || payloadField.length > MAX_JSON_FEEDBACK_BYTES) {
          return jsonError({
            status: 400,
            code: 'VALIDATION_ERROR',
            message: 'بيانات البلاغ مفقودة أو غير صالحة.',
            requestId,
          });
        }
        try {
          rawPayloadObj = JSON.parse(payloadField);
        } catch {
          return jsonError({
            status: 400,
            code: 'INVALID_JSON',
            message: 'تنسيق بيانات البلاغ غير صالح.',
            requestId,
          });
        }

        for (const [fieldName, value] of formData.entries()) {
          if (fieldName === 'payload') continue;
          if (!(value instanceof File)) continue;
          if (validatedImages.length >= limits.feedback_max_images) {
            return jsonError({
              status: 400,
              code: 'TOO_MANY_IMAGES',
              message: `الحد الأقصى للصور المرفقة هو ${limits.feedback_max_images} صور.`,
              requestId,
            });
          }
          const fileBytes = new Uint8Array(await value.arrayBuffer());
          const magic = detectValidatedImageMagic(fileBytes);
          if (!magic) {
            return jsonError({
              status: 400,
              code: 'INVALID_IMAGE',
              message: 'يُسمح فقط بصور PNG أو JPEG أو WebP بحجم حتى 1.25 ميجابايت للصورة.',
              requestId,
            });
          }
          validatedImages.push({
            mimeType: magic.mimeType,
            ext: magic.ext,
            bytes: fileBytes,
          });
        }
      }

      const parsed = FeedbackSubmissionSchema.safeParse(rawPayloadObj);
      if (!parsed.success) {
        return jsonError({
          status: 400,
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'بيانات البلاغ غير صالحة.',
          requestId,
        });
      }

      const ipHash = await resolveHashedClientIp(request, config);
      const result = await submitUserFeedback({
        supabase,
        config,
        user,
        ipHash,
        input: parsed.data,
        images: validatedImages,
        requestId,
      });

      if (!result.ok) {
        return jsonError({
          status: result.status,
          code: result.code,
          message: result.message,
          requestId,
          headers: result.headers,
        });
      }

      return jsonOk(
        {
          ok: true,
          ...(result.accepted ? { accepted: true } : {}),
          report_id: result.report_id,
          issue_number: result.issue_number,
          issue_url: result.issue_url,
          telegram_delivered: result.telegram_delivered,
          ...(result.already_submitted ? { already_submitted: true } : {}),
        },
        { status: result.status, requestId },
      );
    },
  );
}
