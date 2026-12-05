import { describe, expect, it } from 'vitest';
import { extractClientIp } from '@/server/access/guard';
import { readBodyTextWithLimit } from '@/server/http/response';
import { validateNtfyTopicUrlWithDns } from '@/server/security/ntfy-url';
import { isAllowedPushGatewayHost } from '@/server/security/ssrf';

describe('v2.1.2 Batch A Security Hardening', () => {
  it('extractClientIp resists X-Forwarded-For spoofing across cloudflare, caddy, and direct modes', () => {
    const reqCf = new Request('https://mohasba.example.com/api/auth/login', {
      headers: {
        'x-forwarded-for': '1.2.3.4, 198.51.100.22',
        'cf-connecting-ip': '203.0.113.9',
      },
    });
    expect(extractClientIp(reqCf, 'cloudflare')).toBe('203.0.113.9');

    // In caddy mode, spoofed X-Real-Ip / X-Real-Client-Ip are ignored in favor of rightmost XFF
    const reqCaddy = new Request('https://mohasba.example.com/api/auth/login', {
      headers: {
        'x-forwarded-for': '1.2.3.4, 198.51.100.22',
        'x-real-ip': '9.9.9.9',
        'x-real-client-ip': '8.8.4.4',
      },
    });
    expect(extractClientIp(reqCaddy, 'caddy')).toBe('198.51.100.22');

    // Without x-real-ip, rightmost valid hop is picked (never attacker-controlled leftmost)
    const reqXffOnly = new Request('https://mohasba.example.com/api/auth/login', {
      headers: {
        'x-forwarded-for': '8.8.8.8, invalid-token, 198.51.100.44',
      },
    });
    expect(extractClientIp(reqXffOnly, 'caddy')).toBe('198.51.100.44');
    // In direct mode (no reverse proxy), client-supplied XFF is never trusted
    expect(extractClientIp(reqXffOnly, 'direct')).toBeNull();
  });

  it('readBodyTextWithLimit enforces streaming byte caps even without Content-Length', async () => {
    const smallReq = new Request('http://127.0.0.1/api/test', {
      method: 'POST',
      body: JSON.stringify({ hello: 'world' }),
    });
    const okRes = await readBodyTextWithLimit(smallReq, 1024);
    expect(okRes.ok).toBe(true);

    // Oversized declared Content-Length fails immediately
    const declaredBig = new Request('http://127.0.0.1/api/test', {
      method: 'POST',
      headers: { 'content-length': '2048' },
      body: 'x',
    });
    expect(await readBodyTextWithLimit(declaredBig, 512)).toEqual({
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
    });

    // Oversized streamed body without Content-Length fails mid-stream
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(400).fill(97));
        controller.enqueue(new Uint8Array(400).fill(98));
        controller.close();
      },
    });
    const streamedBig = new Request('http://127.0.0.1/api/test', {
      method: 'POST',
      body: stream,
      duplex: 'half',
    } as RequestInit);
    expect(await readBodyTextWithLimit(streamedBig, 512)).toEqual({
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
    });
  });

  it('validateNtfyTopicUrlWithDns blocks DNS rebinding to loopback, IMDS, and ULA IPv6', async () => {
    const loopbackRes = await validateNtfyTopicUrlWithDns(
      'https://rebind.example.com/mohasba-topic',
      async () => [{ address: '127.0.0.1', family: 4 }],
    );
    expect(loopbackRes.ok).toBe(false);

    const imdsRes = await validateNtfyTopicUrlWithDns(
      'https://rebind.example.com/mohasba-topic',
      async () => [{ address: '169.254.169.254', family: 4 }],
    );
    expect(imdsRes.ok).toBe(false);

    const ulaRes = await validateNtfyTopicUrlWithDns(
      'https://rebind.example.com/mohasba-topic',
      async () => [{ address: 'fd12:3456:789a::1', family: 6 }],
    );
    expect(ulaRes.ok).toBe(false);

    const publicRes = await validateNtfyTopicUrlWithDns(
      'https://ntfy.sh/mohasba-topic-ok',
      async () => [{ address: '142.250.190.78', family: 4 }],
    );
    expect(publicRes.ok).toBe(true);
    if (publicRes.ok) {
      expect(publicRes.resolved).toEqual([{ address: '142.250.190.78', family: 4 }]);
    }
  });

  it('isAllowedPushGatewayHost allows official browser push gateways and rejects arbitrary hosts', () => {
    expect(isAllowedPushGatewayHost('fcm.googleapis.com')).toBe(true);
    expect(isAllowedPushGatewayHost('updates.push.services.mozilla.com')).toBe(true);
    expect(isAllowedPushGatewayHost('web.push.apple.com')).toBe(true);
    expect(isAllowedPushGatewayHost('wns2-bl2p.notify.windows.com')).toBe(true);
    expect(isAllowedPushGatewayHost('evil.example.com')).toBe(false);
    expect(isAllowedPushGatewayHost('evil.example.com', ['evil.example.com'])).toBe(true);
  });
});
