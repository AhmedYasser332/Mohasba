import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { APP_VERSION } from '@/domain/changelog';
import { proxy } from '@/proxy';

describe('proxy X-Mohasba-App-Version header emission (QF-018)', () => {
  it('emits X-Mohasba-App-Version on normal /api/* responses with native CORS exposure', () => {
    const req = new NextRequest('https://mohasba.medolingo.me/api/health', {
      method: 'GET',
      headers: {
        origin: 'http://tauri.localhost',
      },
    });
    const res = proxy(req);
    expect(res.headers.get('X-Mohasba-App-Version')).toBe(APP_VERSION);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(
      'http://tauri.localhost',
    );
    expect(res.headers.get('Access-Control-Expose-Headers')).toContain(
      'X-Mohasba-App-Version',
    );
  });
});
