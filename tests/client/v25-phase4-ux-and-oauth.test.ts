import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../src/domain';
import { isEditableTarget } from '../../src/client/components/settings/actions/actions-form-utils';
import {
  clearRecoveredNativeGoogleError,
  consumeRecoveredNativeGooglePending,
  peekRecoveredNativeGoogleError,
  recoverColdBootCapacitorOAuth,
} from '../../src/client/runtime/capacitor/capacitor-oauth-bridge';
import {
  setMohasbaPushPluginForTests,
  type MohasbaPushPluginContract,
} from '../../src/client/runtime/capacitor/capacitor-plugins';
import { applyAuthenticatedUserToLocalState } from '../../src/client/store/auth-local-session';
import type { OutboxEngine } from '../../src/client/sync/outbox-engine';

describe('v2.5 Phase 4 UX & Cold-Boot Capacitor OAuth Recovery', () => {
  const fetchSpy = vi.fn();

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    setMohasbaPushPluginForTests(null);
    vi.unstubAllGlobals();
  });

  it('[QF-020] isEditableTarget returns false for checkbox/radio inputs and true for text inputs', () => {
    class FakeHTMLElement {
      tagName: string;
      type?: string;
      isContentEditable = false;
      constructor(tagName: string, type?: string) {
        this.tagName = tagName;
        this.type = type;
      }
    }
    vi.stubGlobal('HTMLElement', FakeHTMLElement);

    expect(isEditableTarget(new FakeHTMLElement('INPUT', 'checkbox') as unknown as EventTarget)).toBe(false);
    expect(isEditableTarget(new FakeHTMLElement('INPUT', 'radio') as unknown as EventTarget)).toBe(false);
    expect(isEditableTarget(new FakeHTMLElement('INPUT', 'text') as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget(new FakeHTMLElement('TEXTAREA') as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget(new FakeHTMLElement('SELECT') as unknown as EventTarget)).toBe(true);
  });

  it('recovers cold-boot Capacitor OAuth callback + persisted PKCE into needs_invite', async () => {
    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => 'https://mohasba.medolingo.me',
        setItem: () => {},
        removeItem: () => {},
      },
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
      },
    });
    const pkceJson = JSON.stringify({
      codeVerifier: 'v'.repeat(48),
      startedOrigin: 'https://mohasba.medolingo.me',
      purpose: 'login',
      createdAtMs: Date.now() - 5_000,
    });
    const mockPush: MohasbaPushPluginContract = {
      getPushStatus: vi.fn(async () => ({
        fcmCompiled: false,
        fcmToken: null,
        announcementsEnabled: true,
      })),
      setAnnouncementsEnabled: vi.fn(async ({ enabled }) => ({
        ok: true,
        announcementsEnabled: enabled,
      })),
      setPendingLogout: vi.fn(async () => ({ ok: true })),
      savePendingOAuthPkce: vi.fn(async () => ({ ok: true })),
      getPendingOAuthPkce: vi.fn(async () => ({ payloadJson: pkceJson })),
      clearPendingOAuthPkce: vi.fn(async () => ({ ok: true })),
      consumePendingOAuthCallbackUrl: vi.fn(async () => ({
        url: 'mohasba://oauth/callback?ticket=tick_cold_123',
      })),
    };
    setMohasbaPushPluginForTests(mockPush);

    fetchSpy.mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 'needs_invite',
          pending_token: 'pend_tok_1',
          google_email: 'user@example.com',
          google_name: 'Ahmed',
        }),
        { status: 200 },
      ),
    );

    const res = await recoverColdBootCapacitorOAuth();
    expect(res?.outcome).toBe('needs_invite');
    expect(mockPush.clearPendingOAuthPkce).toHaveBeenCalledTimes(1);

    const consumed = consumeRecoveredNativeGooglePending();
    expect(consumed).toEqual({
      pendingToken: 'pend_tok_1',
      codeVerifier: 'v'.repeat(48),
      googleEmail: 'user@example.com',
      googleName: 'Ahmed',
    });
    expect(consumeRecoveredNativeGooglePending()).toBeNull();
  });

  it('surfaces cold-boot OAuth exchange errors instead of swallowing them silently', async () => {
    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => 'https://mohasba.medolingo.me',
        setItem: () => {},
        removeItem: () => {},
      },
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
      },
    });
    const pkceJson = JSON.stringify({
      codeVerifier: 'v'.repeat(48),
      startedOrigin: 'https://mohasba.medolingo.me',
      purpose: 'login',
      createdAtMs: Date.now() - 5_000,
    });
    const mockPush: MohasbaPushPluginContract = {
      getPushStatus: vi.fn(async () => ({
        fcmCompiled: false,
        fcmToken: null,
        announcementsEnabled: true,
      })),
      setAnnouncementsEnabled: vi.fn(async ({ enabled }) => ({
        ok: true,
        announcementsEnabled: enabled,
      })),
      setPendingLogout: vi.fn(async () => ({ ok: true })),
      savePendingOAuthPkce: vi.fn(async () => ({ ok: true })),
      getPendingOAuthPkce: vi.fn(async () => ({ payloadJson: pkceJson })),
      clearPendingOAuthPkce: vi.fn(async () => ({ ok: true })),
      consumePendingOAuthCallbackUrl: vi.fn(async () => ({
        url: 'mohasba://oauth/callback?ticket=tick_susp_1',
      })),
    };
    setMohasbaPushPluginForTests(mockPush);

    fetchSpy.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'ACCOUNT_SUSPENDED',
            message: 'هذا الحساب موقوف مؤقتاً.',
          },
        }),
        { status: 403 },
      ),
    );

    const res = await recoverColdBootCapacitorOAuth();
    expect(res).toEqual({
      outcome: 'error',
      purpose: 'login',
      errorMessage: 'هذا الحساب موقوف مؤقتاً.',
    });
    expect(peekRecoveredNativeGoogleError()).toBe('هذا الحساب موقوف مؤقتاً.');
    clearRecoveredNativeGoogleError();
    expect(peekRecoveredNativeGoogleError()).toBeNull();
  });

  it('applyAuthenticatedUserToLocalState preserves offline outbox on same-user re-login and wipes on account switch', async () => {
    const userA: AuthUser = {
      id: 'user-a',
      username: 'ahmed',
      display_name: 'Ahmed',
      is_owner: false,
      google_linked: true,
    };
    const userB: AuthUser = {
      id: 'user-b',
      username: 'omar',
      display_name: 'Omar',
      is_owner: false,
      google_linked: true,
    };

    const makeMockEngine = (currentUser: AuthUser | null) => ({
      readHydrationState: vi.fn(async () => ({
        currentUser,
        settings: { id: 's1' },
        logs: [{ id: 'l1' }],
        outbox: [{ mutation_id: 'm1' }],
      })),
      wipeForAccountSwitch: vi.fn(async () => {}),
      setCurrentUser: vi.fn(async () => {}),
      setPendingLogout: vi.fn(async () => {}),
    });

    const sameEngine = makeMockEngine(userA);
    const resetSame = vi.fn();
    const resSame = await applyAuthenticatedUserToLocalState({
      engine: sameEngine as unknown as OutboxEngine,
      user: userA,
      resetClientSessionState: resetSame,
    });
    expect(resSame.wiped).toBe(false);
    expect(sameEngine.wipeForAccountSwitch).not.toHaveBeenCalled();
    expect(resetSame).not.toHaveBeenCalled();
    expect(sameEngine.setCurrentUser).toHaveBeenCalledWith(userA, {
      broadcast: true,
    });
    expect(sameEngine.setPendingLogout).toHaveBeenCalledWith(false);

    const switchEngine = makeMockEngine(userA);
    const resetSwitch = vi.fn();
    const resSwitch = await applyAuthenticatedUserToLocalState({
      engine: switchEngine as unknown as OutboxEngine,
      user: userB,
      resetClientSessionState: resetSwitch,
    });
    expect(resSwitch.wiped).toBe(true);
    expect(switchEngine.wipeForAccountSwitch).toHaveBeenCalledWith({
      nextUser: userB,
      reason: 'user_switched',
    });
    expect(resetSwitch).toHaveBeenCalledTimes(1);
  });
});
