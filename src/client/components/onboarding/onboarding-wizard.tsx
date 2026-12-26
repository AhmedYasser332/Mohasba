'use client';

import '../../../app/ux-settings.css';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AR_STRINGS,
  buildTemplateBundle,
  type Action,
  type CalcMethod,
  type RolloverMode,
  type TargetVersion,
  type TemplateLevelId,
} from '@/domain';
import { CITY_PRESETS, detectNearestCityPresetId } from '../../utils/presets';
import { IconChevronLeft, IconExpiredAlert } from '../icons';
import { AiSheetImportModal } from '../import/ai-sheet-import-modal';
import {
  type OnboardingWizardProps,
  type QuickCustomAction,
} from './onboarding-helpers';
import { OnboardingPreviewPanel } from './onboarding-preview-panel';
import { OnboardingStep1LevelSelector } from './onboarding-step1-levels';
import { OnboardingStep2Settings } from './onboarding-step2-settings';
import { OnboardingStep3Profile } from './onboarding-step3-profile';

export function OnboardingWizard({
  busy,
  error,
  user = null,
  isOnline = true,
  onComplete,
  onImportFile,
  onSaveProfile,
  onProfileSessionDismissed,
  onProfileWarning,
}: OnboardingWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [step3ReturnTo, setStep3ReturnTo] = useState<1 | 2>(2);
  const [quickDefaults, setQuickDefaults] = useState(false);
  const [selectedLevel, setSelectedLevel] = useState<TemplateLevelId>('level_0');
  const [isBlankMode, setIsBlankMode] = useState(false);
  const [previewExpanded, setPreviewExpanded] = useState(false);

  // Per-level customization state so switching levels preserves user's tweaks cleanly
  const [excludedPeriodsByLevel, setExcludedPeriodsByLevel] = useState<
    Record<TemplateLevelId, string[]>
  >({ level_0: [], level_1: [], level_2: [], level_3: [] });
  const [excludedActionsByLevel, setExcludedActionsByLevel] = useState<
    Record<TemplateLevelId, string[]>
  >({ level_0: [], level_1: [], level_2: [], level_3: [] });
  const [customActionsByLevel, setCustomActionsByLevel] = useState<
    Record<TemplateLevelId, QuickCustomAction[]>
  >({ level_0: [], level_1: [], level_2: [], level_3: [] });

  const [expandedPeriodIds, setExpandedPeriodIds] = useState<
    Record<string, boolean>
  >({});
  const [quickAddDrafts, setQuickAddDrafts] = useState<Record<string, string>>(
    {},
  );
  const [previewSearch, setPreviewSearch] = useState('');

  // Step 2: General Settings (Location, Rollover, Notifications)
  const initialCityId = useMemo(() => detectNearestCityPresetId(), []);
  const initialCityPreset = useMemo(
    () => CITY_PRESETS.find((c) => c.id === initialCityId) ?? CITY_PRESETS[0]!,
    [initialCityId],
  );
  const [cityPresetId, setCityPresetId] = useState<string>(initialCityPreset.id);
  const [calcMethod, setCalcMethod] = useState<CalcMethod>(
    initialCityPreset.calc_method,
  );
  const [rolloverMode, setRolloverMode] = useState<RolloverMode>('FAJR');
  const [localError, setLocalError] = useState<string | null>(null);
  const [aiImportOpen, setAiImportOpen] = useState(false);

  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const didMountStepRef = useRef(false);

  // Move focus & scroll cleanly to heading whenever user moves between Step 1 and Step 2
  useEffect(() => {
    if (!didMountStepRef.current) {
      didMountStepRef.current = true;
      return;
    }
    headingRef.current?.focus({ preventScroll: true });
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    headingRef.current?.scrollIntoView({
      behavior: reduced ? 'auto' : 'smooth',
      block: 'start',
    });
  }, [step]);

  const activeBundle = useMemo(
    () => buildTemplateBundle(selectedLevel),
    [selectedLevel],
  );

  const excludedPeriodSet = useMemo(
    () => new Set(excludedPeriodsByLevel[selectedLevel]),
    [excludedPeriodsByLevel, selectedLevel],
  );
  const excludedActionSet = useMemo(
    () => new Set(excludedActionsByLevel[selectedLevel]),
    [excludedActionsByLevel, selectedLevel],
  );
  const customActions = customActionsByLevel[selectedLevel];

  const targetByActionId = useMemo(() => {
    const map = new Map<string, TargetVersion>();
    for (const tv of activeBundle.targetVersions) {
      map.set(tv.action_id, tv);
    }
    return map;
  }, [activeBundle.targetVersions]);

  const actionsByPeriodId = useMemo(() => {
    const map = new Map<string, Action[]>();
    for (const action of activeBundle.actions) {
      const list = map.get(action.period_id) ?? [];
      list.push(action);
      map.set(action.period_id, list);
    }
    return map;
  }, [activeBundle.actions]);

  const customActionsByPeriodId = useMemo(() => {
    const map = new Map<string, QuickCustomAction[]>();
    for (const item of customActions) {
      const list = map.get(item.periodId) ?? [];
      list.push(item);
      map.set(item.periodId, list);
    }
    return map;
  }, [customActions]);

  const selectionSummary = useMemo(() => {
    let keptPeriods = 0;
    let keptActions = 0;
    for (const period of activeBundle.periods) {
      if (excludedPeriodSet.has(period.id)) continue;
      const baseActions = actionsByPeriodId.get(period.id) ?? [];
      const customInPeriod = customActionsByPeriodId.get(period.id) ?? [];
      const activeCount =
        baseActions.filter((a) => !excludedActionSet.has(a.id)).length +
        customInPeriod.length;
      if (activeCount > 0) {
        keptPeriods += 1;
        keptActions += activeCount;
      }
    }
    return { keptPeriods, keptActions };
  }, [
    activeBundle.periods,
    actionsByPeriodId,
    customActionsByPeriodId,
    excludedActionSet,
    excludedPeriodSet,
  ]);

  const hasCustomizations =
    excludedPeriodSet.size > 0 ||
    excludedActionSet.size > 0 ||
    customActions.length > 0;

  const allExpanded = useMemo(
    () =>
      activeBundle.periods.length > 0 &&
      activeBundle.periods.every((p) => Boolean(expandedPeriodIds[p.id])),
    [activeBundle.periods, expandedPeriodIds],
  );

  const toggleAllExpanded = () => {
    const nextState = !allExpanded;
    const next: Record<string, boolean> = {};
    for (const p of activeBundle.periods) {
      next[p.id] = nextState;
    }
    setExpandedPeriodIds(next);
  };

  const togglePeriodExpanded = (periodId: string) => {
    setExpandedPeriodIds((prev) => ({ ...prev, [periodId]: !prev[periodId] }));
  };

  const togglePeriodIncluded = (periodId: string) => {
    setLocalError(null);
    const baseActions = actionsByPeriodId.get(periodId) ?? [];
    const customInPeriod = customActionsByPeriodId.get(periodId) ?? [];
    const keptInPeriod =
      baseActions.filter((a) => !excludedActionSet.has(a.id)).length +
      customInPeriod.length;
    const isCurrentlyIncluded =
      !excludedPeriodSet.has(periodId) && keptInPeriod > 0;

    if (isCurrentlyIncluded) {
      setExcludedPeriodsByLevel((prev) => ({
        ...prev,
        [selectedLevel]: Array.from(new Set([...prev[selectedLevel], periodId])),
      }));
    } else {
      const baseActionIds = new Set(baseActions.map((a) => a.id));
      setExcludedPeriodsByLevel((prev) => ({
        ...prev,
        [selectedLevel]: prev[selectedLevel].filter((id) => id !== periodId),
      }));
      setExcludedActionsByLevel((prev) => ({
        ...prev,
        [selectedLevel]: prev[selectedLevel].filter(
          (id) => !baseActionIds.has(id),
        ),
      }));
    }
  };

  const toggleActionIncluded = (periodId: string, actionId: string) => {
    setLocalError(null);
    const isPeriodExcluded = excludedPeriodSet.has(periodId);
    if (isPeriodExcluded) {
      const siblingIds = (actionsByPeriodId.get(periodId) ?? [])
        .map((a) => a.id)
        .filter((id) => id !== actionId);
      setExcludedPeriodsByLevel((prev) => ({
        ...prev,
        [selectedLevel]: prev[selectedLevel].filter((id) => id !== periodId),
      }));
      setExcludedActionsByLevel((prev) => ({
        ...prev,
        [selectedLevel]: Array.from(
          new Set([
            ...prev[selectedLevel].filter((id) => id !== actionId),
            ...siblingIds,
          ]),
        ),
      }));
      return;
    }

    setExcludedActionsByLevel((prev) => {
      const current = prev[selectedLevel];
      const next = current.includes(actionId)
        ? current.filter((id) => id !== actionId)
        : [...current, actionId];
      return { ...prev, [selectedLevel]: next };
    });
  };

  const handleQuickAddAction = (periodId: string) => {
    const raw = (quickAddDrafts[periodId] ?? '').trim();
    if (!raw) return;
    if (customActions.length >= 50) {
      setLocalError(
        'يمكنك إضافة حتى 50 عملاً سريعاً هنا، والباقي بسهولة من الإعدادات لاحقاً.',
      );
      return;
    }
    setLocalError(null);
    const localId = crypto.randomUUID();
    setCustomActionsByLevel((prev) => ({
      ...prev,
      [selectedLevel]: [
        ...prev[selectedLevel],
        { localId, periodId, title: raw.slice(0, 120) },
      ],
    }));
    if (excludedPeriodSet.has(periodId)) {
      setExcludedPeriodsByLevel((prev) => ({
        ...prev,
        [selectedLevel]: prev[selectedLevel].filter((id) => id !== periodId),
      }));
    }
    setQuickAddDrafts((prev) => ({ ...prev, [periodId]: '' }));
  };

  const handleRemoveCustomAction = (localId: string) => {
    setCustomActionsByLevel((prev) => ({
      ...prev,
      [selectedLevel]: prev[selectedLevel].filter((c) => c.localId !== localId),
    }));
  };

  const handleResetLevelCustomizations = () => {
    setExcludedPeriodsByLevel((prev) => ({ ...prev, [selectedLevel]: [] }));
    setExcludedActionsByLevel((prev) => ({ ...prev, [selectedLevel]: [] }));
    setCustomActionsByLevel((prev) => ({ ...prev, [selectedLevel]: [] }));
    setLocalError(null);
  };

  const handleCityPresetChange = (presetId: string) => {
    setCityPresetId(presetId);
    const preset = CITY_PRESETS.find((c) => c.id === presetId);
    if (preset) {
      setCalcMethod(preset.calc_method);
    }
  };

  const buildSettingsPatch = (
    skipCustomSettings: boolean,
  ): Record<string, unknown> => {
    const preset =
      CITY_PRESETS.find((c) => c.id === cityPresetId) ?? CITY_PRESETS[0]!;
    if (skipCustomSettings) {
      return {
        city_name: preset.city_name,
        iana_timezone: preset.iana_timezone,
        latitude: preset.latitude,
        longitude: preset.longitude,
        calc_method: preset.calc_method,
      };
    }
    return {
      city_name: preset.city_name,
      iana_timezone: preset.iana_timezone,
      latitude: preset.latitude,
      longitude: preset.longitude,
      calc_method: calcMethod,
      rollover_mode: rolloverMode,
    };
  };

  const submitOnboarding = async (options: {
    blank?: boolean;
    skipSettings?: boolean;
  }) => {
    setLocalError(null);
    const blank = options.blank ?? isBlankMode;
    const skipSettings = options.skipSettings ?? false;

    if (!blank && selectionSummary.keptActions === 0) {
      setLocalError(
        'اختر عملاً واحداً على الأقل من المعاينة، أو اختر البدء بجدول فارغ.',
      );
      return false;
    }

    if (blank) {
      return await onComplete({
        mode: 'blank',
        settings_patch: buildSettingsPatch(skipSettings),
      });
    }

    const effectiveExcludedPeriods = new Set(excludedPeriodSet);
    for (const p of activeBundle.periods) {
      const baseActions = actionsByPeriodId.get(p.id) ?? [];
      const customInPeriod = customActionsByPeriodId.get(p.id) ?? [];
      const keptCount =
        baseActions.filter((a) => !excludedActionSet.has(a.id)).length +
        customInPeriod.length;
      if (keptCount === 0) {
        effectiveExcludedPeriods.add(p.id);
      }
    }

    // Keep time-bound period reminders enabled by default (NEW-P2-01):
    // periods remain silent until the user subscribes to Web Push or adds an ntfy URL.
    const ok = await onComplete({
      mode: 'template',
      level: selectedLevel,
      excluded_period_ids: Array.from(effectiveExcludedPeriods),
      excluded_action_ids: Array.from(excludedActionSet),
      custom_actions: customActions
        .filter((c) => !effectiveExcludedPeriods.has(c.periodId))
        .map((c) => ({ id: c.localId, period_id: c.periodId, title: c.title })),
      ntfy_all_periods_enabled: true,
      settings_patch: buildSettingsPatch(skipSettings),
    });
    return ok;
  };

  const displayedError = localError ?? error;

  return (
    <section
      className="panel onboarding-shell"
      data-testid="onboarding-wizard"
      aria-labelledby="onboarding-heading"
    >
      <div className="panel-header onboarding-header">
        <div>
          <h2
            ref={headingRef}
            id="onboarding-heading"
            tabIndex={-1}
            className="panel-title onboarding-heading-focus"
          >
            {AR_STRINGS.authAndOnboarding.onboardingTitle}
          </h2>
          <p className="panel-meta m-0 mt-1">
            {step === 1
              ? 'اختر المستوى المناسب لك، عاين أعماله وعدّلها بحرية قبل البدء.'
              : step === 2
                ? 'اضبط الموقع وبداية اليوم والتنبيهات العامة مرة واحدة (قابلة للتعديل لاحقاً).'
                : 'بياناتك الشخصية اختيارية بالكامل — استكملها الآن أو تخطَّها للدخول مباشرة.'}
          </p>
        </div>

        <ol className="onboarding-stepper" aria-label="خطوات الإعداد">
          <li className={step === 1 ? 'is-active' : 'is-done'}>
            <span className="onboarding-step-num nums">1</span>
            <span>اختيار المستوى</span>
          </li>
          <li
            className={
              step === 2 ? 'is-active' : step > 2 ? 'is-done' : ''
            }
          >
            <span className="onboarding-step-num nums">2</span>
            <span>المواقيت واليوم</span>
          </li>
          <li className={step === 3 ? 'is-active' : ''}>
            <span className="onboarding-step-num nums">3</span>
            <span>بياناتك (اختياري)</span>
          </li>
        </ol>
      </div>

      <div className="onboarding-body">
        {displayedError && (
          <div className="confirm-banner delete-warn-banner" role="alert">
            <span className="delete-warn-icon" aria-hidden="true">
              <IconExpiredAlert size="sm" />
            </span>
            <span>{displayedError}</span>
          </div>
        )}

        {step === 1 && (
          <>
            <OnboardingStep1LevelSelector
              selectedLevel={selectedLevel}
              isBlankMode={isBlankMode}
              busy={busy}
              onSelectLevel={(level) => {
                setIsBlankMode(false);
                setSelectedLevel(level);
                setLocalError(null);
              }}
              onSelectBlank={() => {
                setIsBlankMode(true);
                setStep(2);
                setLocalError(null);
              }}
              onImportFile={onImportFile}
            />

            {!isBlankMode && (
              <OnboardingPreviewPanel
                selectedLevel={selectedLevel}
                periods={activeBundle.periods}
                actionsByPeriodId={actionsByPeriodId}
                customActionsByPeriodId={customActionsByPeriodId}
                targetByActionId={targetByActionId}
                excludedPeriodSet={excludedPeriodSet}
                excludedActionSet={excludedActionSet}
                selectionSummary={selectionSummary}
                previewExpanded={previewExpanded}
                hasCustomizations={hasCustomizations}
                allExpanded={allExpanded}
                expandedPeriodIds={expandedPeriodIds}
                quickAddDrafts={quickAddDrafts}
                previewSearch={previewSearch}
                busy={busy}
                onTogglePreviewExpanded={() =>
                  setPreviewExpanded((prev) => !prev)
                }
                onResetCustomizations={handleResetLevelCustomizations}
                onToggleAllExpanded={toggleAllExpanded}
                onPreviewSearchChange={setPreviewSearch}
                onTogglePeriodIncluded={togglePeriodIncluded}
                onTogglePeriodExpanded={togglePeriodExpanded}
                onToggleActionIncluded={toggleActionIncluded}
                onRemoveCustomAction={handleRemoveCustomAction}
                onQuickAddDraftChange={(periodId, val) =>
                  setQuickAddDrafts((prev) => ({ ...prev, [periodId]: val }))
                }
                onQuickAddAction={handleQuickAddAction}
              />
            )}

            <div className="onboarding-footer onboarding-footer-sticky">
              <button
                type="button"
                className="btn btn-live"
                data-testid="onboarding-next-step"
                disabled={
                  busy || (!isBlankMode && selectionSummary.keptActions === 0)
                }
                onClick={() => {
                  setLocalError(null);
                  setStep(2);
                }}
              >
                <span>التالي: الموقع وبداية اليوم</span>
                <IconChevronLeft size="sm" />
              </button>

              <button
                type="button"
                className="btn"
                data-testid="onboarding-quick-start"
                disabled={
                  busy || (!isBlankMode && selectionSummary.keptActions === 0)
                }
                onClick={() => {
                  setLocalError(null);
                  setQuickDefaults(true);
                  setStep3ReturnTo(1);
                  setStep(3);
                }}
              >
                <span>
                  {busy
                    ? 'جاري التهيئة...'
                    : isBlankMode
                      ? 'بدء سريع بجدول فارغ'
                      : 'بدء سريع بالإعدادات الافتراضية'}
                </span>
              </button>
              <button
                type="button"
                className="btn"
                data-testid="onboarding-ai-import-btn"
                disabled={busy}
                onClick={() => setAiImportOpen(true)}
              >
                <span>استيراد جدولي القديم من Excel / Sheets عبر AI</span>
              </button>
            </div>
          </>
        )}

        {step === 2 && (
          <OnboardingStep2Settings
            busy={busy}
            isBlankMode={isBlankMode}
            cityPresetId={cityPresetId}
            calcMethod={calcMethod}
            rolloverMode={rolloverMode}
            onCityPresetChange={handleCityPresetChange}
            onCalcMethodChange={setCalcMethod}
            onRolloverModeChange={setRolloverMode}
            onBack={() => setStep(1)}
            onSkipSettings={() => {
              setQuickDefaults(true);
              setStep3ReturnTo(2);
              setStep(3);
            }}
            onFinish={() => {
              setQuickDefaults(false);
              setStep3ReturnTo(2);
              setStep(3);
            }}
          />
        )}

        {step === 3 && (
          <OnboardingStep3Profile
            user={user}
            isOnline={isOnline}
            busy={busy}
            onBack={() => setStep(step3ReturnTo)}
            onSaveProfile={onSaveProfile}
            onProfileSessionDismissed={onProfileSessionDismissed}
            onProfileWarning={onProfileWarning}
            onProceedToFinish={() =>
              submitOnboarding({
                blank: isBlankMode,
                skipSettings: quickDefaults,
              })
            }
          />
        )}
      </div>

      {aiImportOpen && (
        <AiSheetImportModal
          open
          onClose={() => setAiImportOpen(false)}
        />
      )}
    </section>
  );
}
