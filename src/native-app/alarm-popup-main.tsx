import '@fontsource-variable/readex-pro';
import '../app/globals.css';
import './alarm-popup.css';
import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  isTauriDesktopRuntime,
  tauriInvoke,
  tauriListen,
} from '../client/runtime/tauri/tauri-invoke';

interface ActiveAlarmView {
  instanceId: string;
  kind: 'scheduled' | 'follow_up' | 'quick_alarm' | 'test';
  titleAr: string;
  bodyAr: string;
  snoozeMin: number;
  snoozeCount: number;
  maxSnoozes: number | null;
  canSnooze: boolean;
  isFollowUp: boolean;
  followUpConfirmingUntilMs: number | null;
  audioStoppedAtCap: boolean;
  queuedCount: number;
  theme: 'light' | 'dark' | string;
}

const KEY_GUARD_MS = 750;

function readPreviewAlarmFromQuery(): ActiveAlarmView | null {
  if (typeof window === 'undefined' || isTauriDesktopRuntime()) return null;
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('preview');
  if (!mode) return null;
  const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
  if (mode === 'followup') {
    return {
      instanceId: 'preview-followup',
      kind: 'follow_up',
      titleAr: 'متابعة: تذكير صلاة العصر',
      bodyAr: 'هل أتممت وسجّلت هذه الفترة؟',
      snoozeMin: 5,
      snoozeCount: 0,
      maxSnoozes: 0,
      canSnooze: false,
      isFollowUp: true,
      followUpConfirmingUntilMs: Date.now() + 45_000,
      audioStoppedAtCap: false,
      queuedCount: 0,
      theme,
    };
  }
  return {
    instanceId: `preview-${mode}`,
    kind: 'scheduled',
    titleAr: 'تذكير فترة العصر',
    bodyAr: 'بقي وقت قصير على انتهاء فترة العصر — لا تنسَ تسجيل أعمالك.',
    snoozeMin: 5,
    snoozeCount: mode === 'capped' ? 3 : 1,
    maxSnoozes: 3,
    canSnooze: mode !== 'capped',
    isFollowUp: false,
    followUpConfirmingUntilMs: null,
    audioStoppedAtCap: mode === 'capped',
    queuedCount: mode === 'capped' ? 2 : 0,
    theme,
  };
}

function getKindLabel(kind: ActiveAlarmView['kind'], isFollowUp: boolean): string {
  if (isFollowUp || kind === 'follow_up') return 'تذكير متابعة';
  if (kind === 'quick_alarm') return 'منبّه سريع';
  if (kind === 'test') return 'تجربة المنبّه';
  return 'منبّه المحاسبة';
}

function AlarmPopupApp() {
  const [alarm, setAlarm] = useState<ActiveAlarmView | null>(() =>
    readPreviewAlarmFromQuery(),
  );
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const acceptInputAfterRef = useRef<number>(0);

  const applyAlarmUpdate = useCallback((next: ActiveAlarmView | null) => {
    setNowMs(Date.now());
    setAlarm((prev) => {
      if (next && next.instanceId !== prev?.instanceId) {
        acceptInputAfterRef.current = Date.now() + KEY_GUARD_MS;
        // Never leave keyboard focus on a button when a new alarm pops up
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      }
      return next;
    });
    setErrorMsg(null);
    setBusy(false);
  }, []);

  useEffect(() => {
    const theme = alarm?.theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', theme);
  }, [alarm?.theme]);

  useEffect(() => {
    if (!isTauriDesktopRuntime()) return;
    let active = true;
    let unlisten: (() => void) | null = null;

    void tauriInvoke<ActiveAlarmView | null>('get_active_alarm')
      .then((view) => {
        if (active) applyAlarmUpdate(view);
      })
      .catch(() => {});

    void tauriListen<ActiveAlarmView | null>(
      'mohasba://alarm-state-changed',
      (view) => {
        if (active) applyAlarmUpdate(view);
      },
    ).then((fn) => {
      if (active) {
        unlisten = fn;
      } else {
        fn();
      }
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, [applyAlarmUpdate]);

  useEffect(() => {
    if (!alarm?.followUpConfirmingUntilMs) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [alarm?.followUpConfirmingUntilMs]);

  // 750ms accidental key-press guard after popup appears or transitions to a new alarm
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (Date.now() < acceptInputAfterRef.current) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  const runCommand = useCallback(
    async (cmd: 'alarm_open_main' | 'alarm_snooze' | 'alarm_dismiss' | 'alarm_confirm_followup') => {
      if (busy || !alarm) return;
      setBusy(true);
      setErrorMsg(null);
      if (!isTauriDesktopRuntime()) {
        setBusy(false);
        return;
      }
      try {
        const next = await tauriInvoke<ActiveAlarmView | null>(cmd, {
          instanceId: alarm.instanceId,
        });
        applyAlarmUpdate(next);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
        setBusy(false);
      }
    },
    [alarm, applyAlarmUpdate, busy],
  );

  if (!alarm) {
    return (
      <main className="alarm-popup-shell" aria-live="polite">
        <div className="alarm-popup-content">
          <h1 className="alarm-popup-title">لا يوجد منبّه نشط حالياً</h1>
          <p className="alarm-popup-body">سيغلق هذا التنبيه تلقائياً.</p>
        </div>
      </main>
    );
  }

  const remainingFollowUpSec = alarm.followUpConfirmingUntilMs
    ? Math.max(0, Math.ceil((alarm.followUpConfirmingUntilMs - nowMs) / 1000))
    : null;

  return (
    <main className="alarm-popup-shell" role="alertdialog" aria-labelledby="alarm-popup-title">
      <header className="alarm-popup-header">
        <div className="alarm-popup-badges">
          <span className="alarm-popup-kind">
            <span className="alarm-popup-dot" aria-hidden="true" />
            <span>{getKindLabel(alarm.kind, alarm.isFollowUp)}</span>
          </span>
          {alarm.queuedCount > 0 && (
            <span
              className="alarm-popup-queue-badge"
              data-testid="alarm-popup-queued-badge"
            >
              <bdi dir="ltr">+{alarm.queuedCount}</bdi> منتظر
            </span>
          )}
        </div>
      </header>

      <section className="alarm-popup-content">
        <h1 id="alarm-popup-title" className="alarm-popup-title">
          {alarm.titleAr}
        </h1>
        <p className="alarm-popup-body">{alarm.bodyAr}</p>

        {remainingFollowUpSec !== null && (
          <p className="alarm-popup-notice" data-testid="alarm-popup-followup-timer">
            سيبدأ الرنين تلقائياً خلال {remainingFollowUpSec} ثانية إن لم تؤكد
          </p>
        )}

        {alarm.audioStoppedAtCap && (
          <p className="alarm-popup-notice" data-testid="alarm-popup-audio-capped">
            توقف الصوت تلقائياً بعد 3 دقائق — بانتظار قرارك
          </p>
        )}

        {errorMsg && (
          <p className="alarm-popup-error" role="alert">
            {errorMsg}
          </p>
        )}
      </section>

      <footer className="alarm-popup-actions">
        {alarm.isFollowUp ? (
          <>
            <button
              type="button"
              className="alarm-popup-btn alarm-popup-btn-primary"
              data-testid="alarm-popup-confirm-followup"
              disabled={busy}
              onClick={() => void runCommand('alarm_confirm_followup')}
            >
              نعم، سجّلتها
            </button>
            <button
              type="button"
              className="alarm-popup-btn alarm-popup-btn-secondary"
              data-testid="alarm-popup-open-main"
              disabled={busy}
              onClick={() => void runCommand('alarm_open_main')}
            >
              فتح وتسجيل الآن
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="alarm-popup-btn alarm-popup-btn-primary"
              data-testid="alarm-popup-open-main"
              disabled={busy}
              onClick={() => void runCommand('alarm_open_main')}
            >
              فتح وتسجيل الفترة الآن
            </button>
            <div className="alarm-popup-secondary-row">
              <button
                type="button"
                className="alarm-popup-btn alarm-popup-btn-secondary"
                data-testid="alarm-popup-snooze"
                disabled={busy || !alarm.canSnooze}
                title={
                  alarm.canSnooze
                    ? undefined
                    : 'تم الوصول للحد الأقصى للغفوة لهذا المنبّه'
                }
                onClick={() => void runCommand('alarm_snooze')}
              >
                {alarm.canSnooze
                  ? `غفوة (${alarm.snoozeMin} د)`
                  : 'لا مزيد من الغفوة'}
              </button>
              <button
                type="button"
                className="alarm-popup-btn alarm-popup-btn-ghost"
                data-testid="alarm-popup-dismiss"
                disabled={busy}
                onClick={() => void runCommand('alarm_dismiss')}
              >
                إيقاف
              </button>
            </div>
          </>
        )}
      </footer>
    </main>
  );
}

const rootEl = document.getElementById('alarm-popup-root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <AlarmPopupApp />
    </StrictMode>,
  );
}
