import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '@/client/api/api-client';
import { exportLocalEmergencyBackupFromIdb } from '@/client/db/emergency-export';
import { closeClientDb, runReadWriteTx } from '@/client/db/idb';
import {
  clearClientUpdateRequired,
  getClientUpdateRequiredState,
} from '@/client/runtime/client-update-bus';
import {
  previewNaturalSound,
  stopActiveSoundPreview,
} from '@/client/runtime/audio-preview';
import { detectClientRuntime } from '@/client/runtime/platform';
import {
  hydrateServerOriginFromIdb,
  normalizeServerOrigin,
  probeServerHealth,
  setConfiguredServerOrigin,
} from '@/client/runtime/server-config';
import {
  clearStoredDeviceToken,
  getStoredDeviceToken,
  getStoredDeviceTokenId,
  setStoredDeviceToken,
} from '@/client/runtime/token-storage';
import { runChunkedBackupImport } from '@/client/sync/import-runner';
import { OutboxEngine } from '@/client/sync/outbox-engine';
import {
  buildStarterPack,
  cloneDefaultPrayerQuietWindows,
  makeCellKey,
  STARTER_PACK_ACTION_IDS,
  type AlarmRule,
  type AppSettings,
  type ExportSnapshot,
} from '@/domain';

let dbCounter = 0;
function uniqueDbName(): string {
  dbCounter += 1;
  return `mohasba-v22-client-${Date.now()}-${dbCounter}`;
}

function makeBaseSettings(): AppSettings {
  return {
    id: 1,
    rollover_mode: 'FAJR',
    iana_timezone: 'Africa/Cairo',
    city_name: 'Cairo',
    latitude: 30.0444,
    longitude: 31.2357,
    calc_method: 'Egyptian',
    asr_madhhab: 'Shafi',
    prayer_offsets: {
      fajr: 0,
      sunrise: 0,
      dhuhr: 0,
      asr: 0,
      maghrib: 0,
      isha: 0,
    },
    week_start_day: 6,
    ntfy_master_enabled: false,
    quiet_start_hhmm: '23:00',
    quiet_end_hhmm: '05:00',
    digest_enabled: true,
    digest_hhmm: '22:00',
    backup_reminder_enabled: true,
    onboarding_completed: true,
    last_pruned_date: null,
    show_catchup_banner: true,
    show_normal_day_badge: true,
    exclude_multi_bound_from_bulk_done: false,
    exclude_percentage_from_bulk_done: false,
    ntfy_multi_bound_last_only: false,
    tutorial_completed_at: null,
    default_home_view: 'now',
    default_week_mode: 'standard',
    enter_key_mode: 'editor',
    keyboard_shortcuts: {},
    workspace_epoch: 1,
    web_push_enabled: true,
    app_badge_mode: 'current_period',
    last_seen_changelog_version: null,
    show_hijri_date: true,
    prayer_quiet_enabled: true,
    prayer_quiet_windows: cloneDefaultPrayerQuietWindows(),
    quiet_windows: [],
  };
}

function makeSampleAlarmRule(): AlarmRule {
  return {
    id: '99999999-9999-4999-8999-999999999991',
    title: 'استيقاظ الفجر',
    enabled: true,
    anchor_type: 'prayer',
    prayer_anchor: 'FAJR',
    period_id: null,
    period_edge: null,
    offset_min: -15,
    fixed_hhmm: null,
    days_of_week: [0, 1, 2, 3, 4, 5, 6],
    alert_style: 'alarm',
    snooze_min: 5,
    sound_id: 'water_drop',
    only_if_unlogged: false,
    bypass_sleep_quiet: true,
    respect_prayer_quiet: false,
    target_devices: 'all',
    max_snoozes: 3,
    follow_up_check_min: null,
    sort_order: 0,
  };
}

const g = globalThis as Record<string, unknown>;
const origWindow = g.window;

function installNativeWindowMock(): {
  localStore: Map<string, string>;
  sessionStore: Map<string, string>;
} {
  const localStore = new Map<string, string>();
  const sessionStore = new Map<string, string>();
  g.window = {
    __MOHASBA_NATIVE_RUNTIME__: true,
    location: { protocol: 'http:', pathname: '/', origin: 'http://127.0.0.1:5173' },
    localStorage: {
      getItem: (k: string) => localStore.get(k) ?? null,
      setItem: (k: string, v: string) => {
        localStore.set(k, v);
      },
      removeItem: (k: string) => {
        localStore.delete(k);
      },
      clear: () => {
        localStore.clear();
      },
    },
    sessionStorage: {
      getItem: (k: string) => sessionStore.get(k) ?? null,
      setItem: (k: string, v: string) => {
        sessionStore.set(k, v);
      },
      removeItem: (k: string) => {
        sessionStore.delete(k);
      },
      clear: () => {
        sessionStore.clear();
      },
    },
  };
  return { localStore, sessionStore };
}

describe('v2.2 Phase 3 — Native Client Foundation', () => {
  afterEach(async () => {
    if (origWindow === undefined) {
      delete g.window;
    } else {
      g.window = origWindow;
    }
    await clearStoredDeviceToken();
    clearClientUpdateRequired();
    vi.restoreAllMocks();
  });

  describe('normalizeServerOrigin', () => {
    it('accepts valid HTTPS origins, bare hostnames, and loopback HTTP', () => {
      expect(normalizeServerOrigin('https://mohasba.medolingo.me/')).toEqual({
        ok: true,
        origin: 'https://mohasba.medolingo.me',
      });
      expect(normalizeServerOrigin('mohasba.example.com')).toEqual({
        ok: true,
        origin: 'https://mohasba.example.com',
      });
      expect(normalizeServerOrigin('http://localhost:3000')).toEqual({
        ok: true,
        origin: 'http://localhost:3000',
      });
      expect(normalizeServerOrigin('http://127.0.0.1:8080')).toEqual({
        ok: true,
        origin: 'http://127.0.0.1:8080',
      });
    });

    it('rejects embedded credentials, remote HTTP, paths/queries/hashes, and invalid schemes', () => {
      expect(
        normalizeServerOrigin('https://user:pass@mohasba.example.com').ok,
      ).toBe(false);
      expect(normalizeServerOrigin('http://mohasba.example.com').ok).toBe(
        false,
      );
      expect(normalizeServerOrigin('https://mohasba.example.com/api').ok).toBe(
        false,
      );
      expect(
        normalizeServerOrigin('https://mohasba.example.com/?a=1').ok,
      ).toBe(false);
      expect(
        normalizeServerOrigin('https://mohasba.example.com/#hash').ok,
      ).toBe(false);
      expect(normalizeServerOrigin('javascript:alert(1)').ok).toBe(false);
      expect(normalizeServerOrigin('   ').ok).toBe(false);
    });
  });

  describe('apiFetch Native Bearer transport & 426 handling', () => {
    it('attaches Bearer token, platform headers, credentials=omit, strips keepalive, and triggers 426 bus in Native mode', async () => {
      const dbName = uniqueDbName();
      installNativeWindowMock();
      await setConfiguredServerOrigin('https://selfhost.example.com', dbName);
      await setStoredDeviceToken('mhb_dev.abc123.secretvalue');

      const capturedCalls: Array<{ url: string; init: RequestInit }> = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          capturedCalls.push({ url: String(input), init: init ?? {} });
          return new Response(
            JSON.stringify({
              error: {
                code: 'CLIENT_UPDATE_REQUIRED',
                message: 'يرجى تحديث التطبيق.',
                details: { min_client_version: '2.3.0', app_version: '2.3.0' },
              },
            }),
            {
              status: 426,
              headers: {
                'Content-Type': 'application/json',
                'X-Mohasba-Min-Client-Version': '2.3.0',
              },
            },
          );
        },
      );

      const res = await apiFetch('/api/bootstrap', {
        method: 'GET',
        keepalive: true,
      });

      expect(res.status).toBe(426);
      expect(capturedCalls).toHaveLength(1);
      expect(capturedCalls[0]!.url).toBe(
        'https://selfhost.example.com/api/bootstrap',
      );
      expect(capturedCalls[0]!.init.credentials).toBe('omit');
      expect(capturedCalls[0]!.init.keepalive).toBeUndefined();

      const hdrs = new Headers(capturedCalls[0]!.init.headers);
      expect(hdrs.get('Authorization')).toBe(
        'Bearer mhb_dev.abc123.secretvalue',
      );
      expect(hdrs.get('X-Mohasba-Client-Version')).toBeTruthy();
      expect(hdrs.get('X-Mohasba-Platform')).toBeTruthy();

      const updateState = getClientUpdateRequiredState();
      expect(updateState?.minClientVersion).toBe('2.3.0');
      expect(updateState?.message).toBe('يرجى تحديث التطبيق.');

      closeClientDb(dbName);
    });
  });

  describe('Offline v2.1.9 hydration, emergency export & Outbox 426 pause', () => {
    it('hydrates pre-v2.2 settings cleanly offline and folds pending outbox into restorable emergency JSON', async () => {
      const dbName = uniqueDbName();
      const starter = buildStarterPack('2026-11-01');
      const fajrAction = starter.actions.find(
        (a) => a.id === STARTER_PACK_ACTION_IDS.FAJR_FARD,
      )!;
      const legacySettings = makeBaseSettings() as unknown as Record<
        string,
        unknown
      >;
      delete legacySettings.prayer_quiet_enabled;
      delete legacySettings.prayer_quiet_windows;
      delete legacySettings.quiet_windows;

      const sampleRule = makeSampleAlarmRule();

      await runReadWriteTx(
        ['snapshot', 'logs', 'outbox'],
        async (tx) => {
          const nowIso = '2026-11-10T10:00:00.000Z';
          await tx.objectStore('snapshot').put({
            key: 'settings',
            value: legacySettings as unknown as AppSettings,
            updated_at: nowIso,
          });
          await tx.objectStore('snapshot').put({
            key: 'periods',
            value: starter.periods,
            updated_at: nowIso,
          });
          await tx.objectStore('snapshot').put({
            key: 'actions',
            value: starter.actions,
            updated_at: nowIso,
          });
          await tx.objectStore('snapshot').put({
            key: 'target_versions',
            value: starter.targetVersions,
            updated_at: nowIso,
          });
          await tx.objectStore('snapshot').put({
            key: 'alarm_rules',
            value: [sampleRule],
            updated_at: nowIso,
          });
          await tx.objectStore('logs').put({
            cell_key: makeCellKey(fajrAction.id, '2026-11-09'),
            action_id: fajrAction.id,
            log_date: '2026-11-09',
            availability_override: null,
            status: 'DONE',
            percent_value: null,
            qadaa_resolved_at: null,
            qadaa_dismissed_at: null,
            target_version_id: null,
            note: null,
            note_updated_at: null,
            row_version: 1,
            client_updated_at: nowIso,
            last_mutation_id: '00000000-0000-4000-8000-000000000010',
            last_device_id: 'dev-1',
            server_row_version: 1,
          });
          await tx.objectStore('outbox').put({
            mutation_id: '00000000-0000-4000-8000-000000000011',
            device_id: 'dev-1',
            cell_key: makeCellKey(fajrAction.id, '2026-11-10'),
            batch_id: null,
            hold_until: null,
            parent_mutation_id: null,
            undo_prior_snapshot: null,
            action_id: fajrAction.id,
            log_date: '2026-11-10',
            availability_override: null,
            status: 'DONE',
            percent_value: null,
            qadaa_resolved_at: null,
            qadaa_dismissed_at: null,
            note: 'صليت جماعة',
            note_updated_at: nowIso,
            client_target_version_id: null,
            base_row_version: 0,
            client_updated_at: nowIso,
            state: 'pending',
            attempt_count: 0,
            last_error: null,
            last_http_status: null,
            created_at: Date.now(),
            updated_at: Date.now(),
          });
        },
        dbName,
      );

      const engine = new OutboxEngine({ dbName });
      const hydrated = await engine.readHydrationState();
      expect(hydrated.settings?.prayer_quiet_enabled).toBe(true);
      expect(hydrated.settings?.prayer_quiet_windows.fajr.duration_min).toBe(
        40,
      );
      expect(hydrated.settings?.quiet_windows).toHaveLength(1);
      expect(hydrated.settings?.quiet_windows[0]?.kind).toBe('sleep');
      expect(hydrated.settings?.quiet_windows[0]?.start_hhmm).toBe('23:00');
      expect(hydrated.alarmRules).toHaveLength(1);

      const backup = await exportLocalEmergencyBackupFromIdb(dbName);
      expect(backup.schema_version).toBe(1);
      expect(backup.alarm_rules).toHaveLength(1);
      expect(backup.settings?.prayer_quiet_windows.maghrib.duration_min).toBe(
        25,
      );
      expect(backup.daily_logs).toHaveLength(2);
      const folded = backup.daily_logs?.find(
        (l) => l.log_date === '2026-11-10',
      );
      expect(folded?.status).toBe('DONE');
      expect(folded?.note).toBe('صليت جماعة');
      expect(folded?.row_version).toBeGreaterThanOrEqual(1);

      closeClientDb(dbName);
    });

    it('pauses OutboxEngine non-destructively on HTTP 426 without incrementing attempts or marking attention_needed', async () => {
      const dbName = uniqueDbName();
      const starter = buildStarterPack('2026-11-01');
      const fajrAction = starter.actions.find(
        (a) => a.id === STARTER_PACK_ACTION_IDS.FAJR_FARD,
      )!;

      const fetchMock = vi.fn(async () => {
        return new Response(
          JSON.stringify({
            error: {
              code: 'CLIENT_UPDATE_REQUIRED',
              message: 'Update required',
              details: { min_client_version: '2.3.0' },
            },
          }),
          {
            status: 426,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      });

      const engine = new OutboxEngine({
        dbName,
        fetchFn: fetchMock as unknown as typeof fetch,
      });

      await runReadWriteTx(
        ['meta'],
        async (tx) => {
          await tx.objectStore('meta').put({
            key: 'current_user_id',
            value: '11111111-1111-4111-8111-111111111111',
          });
        },
        dbName,
      );

      await engine.enqueueCellMutations(
        [
          {
            action: fajrAction,
            logDate: '2026-11-10',
            status: 'DONE',
          },
        ],
        { holdMs: 0 },
      );

      const flushRes = await engine.flushOutbox();
      expect(flushRes.ok).toBe(false);
      expect(flushRes.reason).toBe('client_update_required');

      const hydrated = await engine.readHydrationState();
      expect(hydrated.outbox).toHaveLength(1);
      expect(hydrated.outbox[0]!.state).toBe('pending');
      expect(hydrated.outbox[0]!.attempt_count).toBe(0);

      const drainRes = await engine.drainBeforeCrud();
      expect(drainRes.ok).toBe(false);
      expect(drainRes.reason).toBe('client_update_required');

      closeClientDb(dbName);
    });
  });

  describe('runChunkedBackupImport alarm_rules parity', () => {
    it('sends alarm_rules in Chunk 1a and does not re-send alarm_rules in later chunks', async () => {
      const starter = buildStarterPack('2026-11-01');
      const sampleRule = makeSampleAlarmRule();
      const snapshot: ExportSnapshot = {
        schema_version: 1,
        exported_at: '2026-11-10T10:00:00.000Z',
        settings: makeBaseSettings(),
        periods: starter.periods,
        actions: starter.actions,
        target_versions: starter.targetVersions,
        alarm_rules: [sampleRule],
        daily_logs: [],
      };

      const sentPayloads: Array<Record<string, unknown>> = [];
      const result = await runChunkedBackupImport({
        snapshot,
        importBackupChunk: async (payload: Record<string, unknown>) => {
          sentPayloads.push(payload);
          return { ok: true, data: { ok: true, workspace_epoch: 2 } };
        },
      });

      expect(result.ok).toBe(true);
      expect(sentPayloads.length).toBeGreaterThanOrEqual(2);
      expect(sentPayloads[0]!.alarm_rules).toEqual([sampleRule]);
      for (let i = 1; i < sentPayloads.length; i += 1) {
        expect(sentPayloads[i]!.alarm_rules).toBeUndefined();
      }
    });
  });

  describe('Phase 3 Neutral Review Regression Guards', () => {
    it('clears stored Bearer token on server-origin switch and omits Authorization on /api/auth/native/login', async () => {
      const dbName = uniqueDbName();
      installNativeWindowMock();
      await setConfiguredServerOrigin('https://server-a.example.com', dbName);
      await setStoredDeviceToken('mhb_dev.serverA.secret');
      expect(await getStoredDeviceToken()).toBe('mhb_dev.serverA.secret');

      // Switching to Server B must clear Server A's Bearer token
      await setConfiguredServerOrigin('https://server-b.example.com', dbName);
      expect(await getStoredDeviceToken()).toBeNull();

      // Even if a token exists, /api/auth/native/login must NOT attach Authorization
      await setStoredDeviceToken('mhb_dev.stale.secret');
      const authHeaders: Array<string | null> = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          authHeaders.push(new Headers(init?.headers).get('Authorization'));
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      );

      await apiFetch('/api/auth/native/login', {
        method: 'POST',
        body: JSON.stringify({ username: 'a', password: 'b' }),
      });
      expect(authHeaders).toEqual([null]);
      closeClientDb(dbName);
    });

    it('prioritizes tauri:/capacitor: protocol over __MOHASBA_NATIVE_RUNTIME__ fallback', () => {
      installNativeWindowMock();
      (g.window as { location: { protocol: string } }).location.protocol =
        'tauri:';
      expect(detectClientRuntime()).toBe('tauri');

      (g.window as { location: { protocol: string } }).location.protocol =
        'capacitor:';
      expect(detectClientRuntime()).toBe('capacitor');
    });

    it('preserves meta.server_origin across wipeForAccountSwitch and never overwrites newer localStorage from stale IDB', async () => {
      const dbName = uniqueDbName();
      installNativeWindowMock();
      await setConfiguredServerOrigin('https://primary.example.com', dbName);

      const engine = new OutboxEngine({ dbName });
      await engine.wipeForAccountSwitch({ nextUser: null, reason: 'logout' });

      // Clearing localStorage simulates fresh storage recovery -> IDB still has primary origin
      (g.window as { localStorage: { clear: () => void } }).localStorage.clear();
      expect(await hydrateServerOriginFromIdb(dbName)).toBe(
        'https://primary.example.com',
      );

      // Newer localStorage must NOT be overwritten by stale IDB value
      (
        g.window as { localStorage: { setItem: (k: string, v: string) => void } }
      ).localStorage.setItem(
        'mohasba.native.server_origin',
        'https://newer-local.example.com',
      );
      expect(await hydrateServerOriginFromIdb(dbName)).toBe(
        'https://newer-local.example.com',
      );
      closeClientDb(dbName);
    });

    it('cancels in-flight previewNaturalSound decode when stopActiveSoundPreview is called', async () => {
      installNativeWindowMock();
      const startSpy = vi.fn();
      let resolveFetch!: (res: Response) => void;
      vi.spyOn(globalThis, 'fetch').mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      );
      (g.window as Record<string, unknown>).AudioContext = class {
        state = 'running';
        destination = {};
        resume = vi.fn(async () => {});
        decodeAudioData = vi.fn(async () => ({ duration: 2 }) as AudioBuffer);
        createBufferSource = vi.fn(() => ({
          buffer: null,
          connect: vi.fn(),
          start: startSpy,
          stop: vi.fn(),
          disconnect: vi.fn(),
          onended: null,
        }));
      };

      const pending = previewNaturalSound('rain_pulse');
      stopActiveSoundPreview();
      resolveFetch(new Response(new ArrayBuffer(16), { status: 200 }));
      await pending;

      expect(startSpy).not.toHaveBeenCalled();
    });

    it('never sends X-Mohasba-Client-Version on Web requests, omits Authorization on /api/auth/config, never stores tokens in localStorage, and rejects legacy health servers', async () => {
      // 1) Web mode must NEVER send X-Mohasba-Client-Version (prevents 426 on Web PWA tabs)
      const webHeaders: Headers[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          webHeaders.push(new Headers(init?.headers));
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      );
      await apiFetch('/api/settings', { method: 'PATCH', body: '{}' });
      expect(webHeaders[0]?.get('X-Mohasba-Client-Version')).toBeNull();
      expect(webHeaders[0]?.get('Authorization')).toBeNull();

      // 2) Native token storage must NEVER touch localStorage and must clear stale deviceId
      const { localStore } = installNativeWindowMock();
      await setStoredDeviceToken('mhb_dev.tok1.sec', 'dev-1');
      expect(await getStoredDeviceTokenId()).toBe('dev-1');
      expect(Array.from(localStore.keys())).toHaveLength(0);
      await setStoredDeviceToken('mhb_dev.tok2.sec');
      expect(await getStoredDeviceTokenId()).toBeNull();

      // 3) /api/auth/config omits Authorization in Native mode
      const configAuth: Array<string | null> = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          configAuth.push(new Headers(init?.headers).get('Authorization'));
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      );
      await apiFetch('/api/auth/config', { method: 'GET' });
      expect(configAuth).toEqual([null]);

      // 4) probeServerHealth rejects legacy v2.1.9 servers missing min_client_version
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        return new Response(
          JSON.stringify({ ok: true, app_version: '2.1.9' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      });
      const legacyProbe = await probeServerHealth('https://legacy.example.com');
      expect(legacyProbe.ok).toBe(false);
      expect(legacyProbe.clientSupported).toBe(false);
    });
  });
});
