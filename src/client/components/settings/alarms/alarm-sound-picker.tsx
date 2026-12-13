'use client';

import React, { useMemo } from 'react';
import type { AlarmSoundId } from '@/domain';
import { getSoundsGroupedByCategory } from './alarms-ui-constants';

interface AlarmSoundPickerProps {
  selectedSoundId: AlarmSoundId;
  playingSoundId: AlarmSoundId | null;
  onSelect: (soundId: AlarmSoundId) => void;
  onPreview: (soundId: AlarmSoundId) => void;
}

export function AlarmSoundPicker({
  selectedSoundId,
  playingSoundId,
  onSelect,
  onPreview,
}: AlarmSoundPickerProps) {
  const soundGroups = useMemo(() => getSoundsGroupedByCategory(), []);

  return (
    <div className="flex flex-col gap-2 text-xs">
      <span className="text-[var(--ink-secondary)] font-medium">
        صوت التنبيه (أصوات طبيعية صافية بدون أي موسيقى)
      </span>
      <div className="flex flex-col gap-3 p-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-subtle)] max-h-64 overflow-y-auto">
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border-hairline)]">
          <label className="inline-flex items-center gap-2 cursor-pointer min-h-[40px]">
            <input
              type="radio"
              name="alarm-sound-id"
              checked={selectedSoundId === 'silent'}
              onChange={() => onSelect('silent')}
            />
            <span className="font-medium">صامت (إشعار مرئي فقط)</span>
          </label>
        </div>

        {soundGroups.map((group) => (
          <div key={group.category} className="flex flex-col gap-1.5">
            <span className="text-[11px] font-bold text-[var(--ink-secondary)]">
              {group.labelAr}
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {group.sounds.map((sound) => {
                const isPlaying = playingSoundId === sound.id;
                return (
                  <div
                    key={sound.id}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
                  >
                    <label className="inline-flex items-center gap-2 cursor-pointer min-h-[38px] flex-1 min-w-0">
                      <input
                        type="radio"
                        name="alarm-sound-id"
                        checked={selectedSoundId === sound.id}
                        onChange={() => onSelect(sound.id)}
                      />
                      <span className="leading-snug">{sound.labelAr}</span>
                    </label>
                    <button
                      type="button"
                      className="btn btn-sm min-h-[38px] px-2.5 shrink-0"
                      aria-label={`${isPlaying ? 'إيقاف' : 'سماع'} ${sound.labelAr}`}
                      data-testid={`sound-preview-${sound.id}`}
                      onClick={() => onPreview(sound.id)}
                    >
                      {isPlaying ? 'إيقاف' : 'سماع'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
