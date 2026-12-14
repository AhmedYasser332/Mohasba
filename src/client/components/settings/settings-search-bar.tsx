'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { IconCross } from '../icons';
import { Tooltip } from '../tooltip';
import type { SettingSearchEntry } from './settings-search-index';

interface SettingsSearchBarProps {
  query: string;
  onQueryChange: (next: string) => void;
  results: readonly SettingSearchEntry[];
  onSelectResult: (entry: SettingSearchEntry) => void;
}

export function SettingsSearchBar({
  query,
  onQueryChange,
  results,
  onSelectResult,
}: SettingsSearchBarProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listboxId = useId();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const hasQuery = query.trim().length > 0;
  const isExpanded = popoverOpen && hasQuery;
  const hasResults = results.length > 0;
  const safeActiveIndex = hasResults
    ? Math.min(activeIndex, results.length - 1)
    : -1;
  const activeOptionId =
    isExpanded && safeActiveIndex >= 0
      ? `${listboxId}-opt-${safeActiveIndex}`
      : undefined;

  useEffect(() => {
    if (!isExpanded) return;
    const onPointerDown = (e: PointerEvent) => {
      const root = containerRef.current;
      if (root && !root.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [isExpanded]);

  useEffect(() => {
    if (!isExpanded || !activeOptionId) return;
    document.getElementById(activeOptionId)?.scrollIntoView({
      block: 'nearest',
    });
  }, [activeOptionId, isExpanded]);

  const handleSelect = (entry: SettingSearchEntry) => {
    setPopoverOpen(false);
    setActiveIndex(0);
    onSelectResult(entry);
  };

  return (
    <div
      ref={containerRef}
      className="settings-search-combobox"
      onBlur={(e) => {
        if (
          e.relatedTarget &&
          !containerRef.current?.contains(e.relatedTarget as Node)
        ) {
          setPopoverOpen(false);
        }
      }}
    >
      <div className="settings-search-wrap">
        <span className="settings-search-icon" aria-hidden="true">
          <svg
            className="icon icon-sm"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="11" cy="11" r="7" />
            <line x1="20" y1="20" x2="16.2" y2="16.2" />
          </svg>
        </span>

        <input
          ref={inputRef}
          type="search"
          role="combobox"
          className="settings-search-input"
          data-testid="settings-search-input"
          aria-label="بحث في الإعدادات"
          aria-expanded={isExpanded}
          aria-controls={isExpanded && hasResults ? listboxId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={activeOptionId}
          placeholder="ابحث في الإعدادات (إزاحة، نسبة...)"
          value={query}
          onFocus={() => {
            if (query.trim().length > 0) {
              setPopoverOpen(true);
            }
          }}
          onChange={(e) => {
            const next = e.target.value;
            onQueryChange(next);
            setActiveIndex(0);
            setPopoverOpen(next.trim().length > 0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              if (!hasQuery) return;
              e.preventDefault();
              e.stopPropagation();
              if (!isExpanded) {
                setPopoverOpen(true);
                setActiveIndex(0);
              } else if (hasResults) {
                setActiveIndex((prev) => (prev + 1) % results.length);
              }
              return;
            }
            if (e.key === 'ArrowUp') {
              if (!hasQuery) return;
              e.preventDefault();
              e.stopPropagation();
              if (!isExpanded) {
                setPopoverOpen(true);
                setActiveIndex(Math.max(0, results.length - 1));
              } else if (hasResults) {
                setActiveIndex(
                  (prev) => (prev - 1 + results.length) % results.length,
                );
              }
              return;
            }
            if (e.key === 'Enter') {
              if (isExpanded && safeActiveIndex >= 0 && results[safeActiveIndex]) {
                e.preventDefault();
                e.stopPropagation();
                handleSelect(results[safeActiveIndex]!);
              }
              return;
            }
            if (e.key === 'Escape') {
              if (isExpanded || query.length > 0) {
                e.preventDefault();
                e.stopPropagation();
                if (isExpanded) {
                  setPopoverOpen(false);
                } else {
                  onQueryChange('');
                }
              }
            }
          }}
        />

        {query.length > 0 && (
          <Tooltip content="مسح البحث" description="إغلاق نتائج البحث">
            <button
              type="button"
              className="settings-search-clear"
              aria-label="مسح البحث"
              onClick={() => {
                onQueryChange('');
                setPopoverOpen(false);
                setActiveIndex(0);
                inputRef.current?.focus();
              }}
            >
              <IconCross size="sm" />
            </button>
          </Tooltip>
        )}
      </div>

      {isExpanded &&
        (hasResults ? (
          <div
            id={listboxId}
            role="listbox"
            aria-label="نتائج البحث في الإعدادات"
            className="settings-search-popover"
            data-testid="settings-search-results"
          >
            {results.map((entry, idx) => {
              const isSelected = idx === safeActiveIndex;
              return (
                <button
                  key={entry.id}
                  id={`${listboxId}-opt-${idx}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={isSelected}
                  className={`settings-search-option ${isSelected ? 'is-active' : ''}`}
                  data-testid={`settings-search-option-${entry.id}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => handleSelect(entry)}
                >
                  <span className="settings-search-option-head">
                    <span className="settings-search-option-title">
                      {entry.title}
                    </span>
                    <span className="settings-search-option-crumb">
                      {entry.breadcrumb}
                    </span>
                  </span>
                  <span className="settings-search-option-desc">
                    {entry.description}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <div
            className="settings-search-popover"
            data-testid="settings-search-results"
          >
            <div className="settings-search-empty" role="status">
              لا توجد إعدادات مطابقة لـ «<bdi>{query.trim()}</bdi>».
            </div>
          </div>
        ))}
    </div>
  );
}
