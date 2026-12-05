import { z } from 'zod';
import { ServiceError } from '../errors';

export const MAX_AUTH_BODY_BYTES = 16 * 1024; // 16 KiB
export const MAX_DEFAULT_JSON_BODY_BYTES = 256 * 1024; // 256 KiB
export const MAX_IMPORT_JSON_BODY_BYTES = 512 * 1024; // 512 KiB

const UuidParamSchema = z.string().uuid();

const DeleteForceBodySchema = z
  .object({ force: z.boolean().optional() })
  .strict();

export function parseUuidParam(rawId: string, label: string = 'id'): string {
  const parsed = UuidParamSchema.safeParse(rawId);
  if (!parsed.success) {
    throw new ServiceError(400, 'INVALID_ID', `Invalid ${label} UUID.`);
  }
  return parsed.data;
}

/**
 * Reads a request body as UTF-8 text while enforcing a hard byte ceiling BEFORE
 * buffering arbitrarily large payloads into V8 memory (OOM defense).
 */
export async function readBodyTextWithLimit(
  req: Request,
  maxBytes: number = MAX_DEFAULT_JSON_BODY_BYTES,
): Promise<{ ok: true; text: string } | { ok: false; code: 'PAYLOAD_TOO_LARGE' }> {
  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await req.body?.cancel();
      } catch {
        // ignore
      }
      return { ok: false, code: 'PAYLOAD_TOO_LARGE' };
    }
  }

  if (!req.body) {
    const text = await req.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      return { ok: false, code: 'PAYLOAD_TOO_LARGE' };
    }
    return { ok: true, text };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, code: 'PAYLOAD_TOO_LARGE' };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder('utf-8').decode(merged) };
}

export function getRequestId(req: Request): string {
  const incoming = req.headers.get('x-request-id')?.trim();
  if (incoming && incoming.length > 0) {
    return incoming.slice(0, 64);
  }
  return crypto.randomUUID();
}

export function jsonOk(
  data: unknown,
  options?: {
    status?: number;
    requestId?: string;
    headers?: HeadersInit;
  },
): Response {
  const headers = new Headers(options?.headers);
  headers.set('content-type', 'application/json; charset=utf-8');
  if (!headers.has('cache-control')) {
    headers.set('cache-control', 'no-store');
  }
  if (options?.requestId) {
    headers.set('x-request-id', options.requestId);
  }
  return new Response(JSON.stringify(data), {
    status: options?.status ?? 200,
    headers,
  });
}

export function jsonError(params: {
  status: number;
  code: string;
  message: string;
  requestId: string;
  details?: unknown;
  headers?: HeadersInit;
}): Response {
  const headers = new Headers(params.headers);
  headers.set('content-type', 'application/json; charset=utf-8');
  if (!headers.has('cache-control')) {
    headers.set('cache-control', 'no-store');
  }
  headers.set('x-request-id', params.requestId);

  return new Response(
    JSON.stringify({
      error: {
        code: params.code,
        message: params.message,
        ...(params.details !== undefined ? { details: params.details } : {}),
      },
      request_id: params.requestId,
    }),
    {
      status: params.status,
      headers,
    },
  );
}

export async function parseDeleteForceFlag(req: Request): Promise<boolean> {
  const url = new URL(req.url);
  let force = url.searchParams.get('force') === 'true';
  const bodyRead = await readBodyTextWithLimit(req, MAX_AUTH_BODY_BYTES);
  if (!bodyRead.ok) {
    throw new ServiceError(
      413,
      'PAYLOAD_TOO_LARGE',
      'DELETE request body exceeds maximum allowed size.',
    );
  }
  const rawText = bodyRead.text.trim();
  if (rawText.length > 0) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      throw new ServiceError(
        400,
        'INVALID_JSON',
        'Malformed JSON body on DELETE request.',
      );
    }
    const validated = DeleteForceBodySchema.safeParse(parsedJson);
    if (!validated.success) {
      throw new ServiceError(
        400,
        'VALIDATION_ERROR',
        'Invalid DELETE request body; expected optional boolean "force".',
        validated.error.flatten(),
      );
    }
    if (validated.data.force === true) {
      force = true;
    }
  }
  return force;
}

export async function parseJsonBody<TSchema extends z.ZodTypeAny>(
  req: Request,
  schema: TSchema,
  requestId: string,
  options?: { maxBytes?: number },
): Promise<
  { ok: true; data: z.output<TSchema> } | { ok: false; response: Response }
> {
  const maxBytes = options?.maxBytes ?? MAX_DEFAULT_JSON_BODY_BYTES;
  let bodyRead: { ok: true; text: string } | { ok: false; code: 'PAYLOAD_TOO_LARGE' };
  try {
    bodyRead = await readBodyTextWithLimit(req, maxBytes);
  } catch {
    return {
      ok: false,
      response: jsonError({
        status: 400,
        code: 'INVALID_JSON',
        message: 'Failed reading request body.',
        requestId,
      }),
    };
  }

  if (!bodyRead.ok) {
    return {
      ok: false,
      response: jsonError({
        status: 413,
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request body exceeds maximum allowed size.',
        requestId,
      }),
    };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(bodyRead.text);
  } catch {
    return {
      ok: false,
      response: jsonError({
        status: 400,
        code: 'INVALID_JSON',
        message: 'Request body must be valid JSON.',
        requestId,
      }),
    };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: jsonError({
        status: 400,
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed.',
        details: parsed.error.flatten(),
        requestId,
      }),
    };
  }

  return { ok: true, data: parsed.data };
}
