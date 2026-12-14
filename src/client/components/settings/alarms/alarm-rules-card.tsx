'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  MAX_ALARM_RULES_PER_USER,
  type AlarmRule,
  type Period,
} from '@/domain';
import {
  previewNaturalSound,
  stopActiveSoundPreview,
} from '../../../runtime/audio-preview';
import { IconPlus, IconTrash } from '../../icons';
import {
  ALERT_STYLE_LABELS_AR,
  TARGET_DEVICES_LABELS_AR,
  formatAnchorSummaryAr,
  formatDaysSummaryAr,
  getAlarmSoundLabelAr,
} from './alarms-ui-constants';

interface AlarmRulesCardProps {
  alarmRules: readonly AlarmRule[];
  periods: readonly Period[];
  isOnline: boolean;
  busy: boolean;
  onAddNew: () => void;
  onEdit: (rule: AlarmRule) => void;
  onToggleEnabled: (rule: AlarmRule) => Promise<void>;
  onDelete: (rule: AlarmRule) => Promise<void>;
}

export function AlarmRulesCard({
  alarmRules,
  periods,
  isOnline,
  busy,
  onAddNew,
  onEdit,
  onToggleEnabled,
  onDelete,
}: AlarmRulesCardProps) {
  const [playingRuleId, setPlayingRuleId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const periodsById = useMemo(
    () => new Map(periods.map((p) => [p.id, p])),
    [periods],
  );

  useEffect(() => {
    return () => {
      stopActiveSoundPreview();
    };
  }, []);

  const handlePlayPreview = async (rule: AlarmRule) => {
    if (playingRuleId === rule.id) {
      stopActiveSoundPreview();
      setPlayingRuleId(null);
      return;
    }
    setPlayingRuleId(rule.id);
    const res = await previewNaturalSound(rule.sound_id, () => {
      setPlayingRuleId((cur) => (cur === rule.id ? null : cur));
    });
    if (!res.ok) {
      setPlayingRuleId(null);
    }
  };

  const canCreate = alarmRules.length < MAX_ALARM_RULES_PER_USER;

  return (
    <section
      className="settings-group"
      aria-labelledby="alarm-rules-heading"
      data-testid="settings-alarm-rules-card"
      data-setting-id="alarms-rules-list"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="alarm-rules-heading" className="settings-group-title">
            المنبهات والتذكيرات المخصصة ({alarmRules.length} /{' '}
            {MAX_ALARM_RULES_PER_USER})
          </h3>
          <p className="settings-group-desc">
            أنشئ منبهات مرتبطة بالصلوات أو بفتراتك أو بأوقات ثابتة مع أصوات
            طبيعية هادئة. تُزامَن عبر أجهزتك وتعمل دون إنترنت في تطبيقات سطح
            المكتب وأندرويد.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-sm min-h-[44px] inline-flex items-center gap-1.5"
          disabled={!isOnline || busy || !canCreate}
          data-testid="alarm-rules-add-btn"
          onClick={onAddNew}
        >
          <IconPlus size="sm" />
          <span>إضافة منبه</span>
        </button>
      </div>

      <div className="settings-group-body">
        {alarmRules.length === 0 ? (
          <div className="settings-row">
            <span className="settings-row-desc">
              لا توجد منبهات مخصصة بعد. يمكنك إضافة منبه قبل الفجر، أو تذكير
              هادئ للأذكار، أو منبه قبل نهاية فترة محددة.
            </span>
          </div>
        ) : (
          alarmRules.map((rule) => {
            const isPlaying = playingRuleId === rule.id;
            const isConfirmingDelete = confirmDeleteId === rule.id;
            return (
              <div
                key={rule.id}
                className="settings-row"
                data-testid={`alarm-rule-row-${rule.id}`}
                style={{ opacity: rule.enabled ? 1 : 0.65 }}
              >
                <div className="settings-row-info">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex items-center gap-2 cursor-pointer min-h-[44px]">
                      <input
                        type="checkbox"
                        className="settings-switch"
                        checked={rule.enabled}
                        disabled={!isOnline || busy}
                        onChange={() => {
                          void onToggleEnabled(rule);
                        }}
                      />
                      <span className="settings-row-title">{rule.title}</span>
                    </label>
                    <span className="count-chip">
                      {rule.alert_style === 'alarm'
                        ? rule.max_snoozes === 0
                          ? 'منبه · بدون غفوة'
                          : rule.max_snoozes === null
                            ? `منبه · غفوة ${rule.snooze_min} د (∞)`
                            : `منبه · غفوة ${rule.snooze_min} د`
                        : ALERT_STYLE_LABELS_AR.gentle}
                    </span>
                    {rule.target_devices !== 'all' && (
                      <span className="count-chip">
                        {TARGET_DEVICES_LABELS_AR[rule.target_devices]}
                      </span>
                    )}
                    {rule.alert_style === 'alarm' &&
                      rule.follow_up_check_min !== null && (
                        <span className="count-chip">
                          متابعة {rule.follow_up_check_min} د
                        </span>
                      )}
                    {rule.bypass_sleep_quiet && (
                      <span className="rate-pill good">يتجاوز النوم</span>
                    )}
                  </div>
                  <span className="settings-row-desc">
                    {formatAnchorSummaryAr(rule, periodsById)} ·{' '}
                    {formatDaysSummaryAr(rule.days_of_week)} ·{' '}
                    {getAlarmSoundLabelAr(rule.sound_id)}
                  </span>
                </div>

                <div className="settings-row-control flex flex-wrap items-center gap-2">
                  {rule.sound_id !== 'silent' && (
                    <button
                      type="button"
                      className="btn btn-sm min-h-[44px]"
                      onClick={() => {
                        void handlePlayPreview(rule);
                      }}
                    >
                      {isPlaying ? 'إيقاف' : 'سماع'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm min-h-[44px]"
                    disabled={!isOnline || busy}
                    onClick={() => onEdit(rule)}
                  >
                    تعديل
                  </button>
                  {isConfirmingDelete ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        className="btn btn-sm btn-danger min-h-[44px]"
                        disabled={!isOnline || busy}
                        onClick={() => {
                          setConfirmDeleteId(null);
                          void onDelete(rule);
                        }}
                      >
                        تأكيد الحذف
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm min-h-[44px]"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        تراجع
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm min-h-[44px]"
                      disabled={!isOnline || busy}
                      aria-label={`حذف منبه ${rule.title}`}
                      onClick={() => setConfirmDeleteId(rule.id)}
                    >
                      <IconTrash size="sm" />
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
