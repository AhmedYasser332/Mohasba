'use client';

import React from 'react';
import { IconChevronLeft } from '../icons';
import {
  NAV_GROUPS,
  type NavSectionDefinition,
  type SettingsSectionKey,
} from './settings-nav-config';
import { SettingsSearchBar } from './settings-search-bar';
import type { SettingSearchEntry } from './settings-search-index';

interface SettingsMobileHomeProps {
  visibleSections: readonly NavSectionDefinition[];
  searchQuery: string;
  onSearchQueryChange: (next: string) => void;
  searchResults: readonly SettingSearchEntry[];
  onSelectSearchResult: (entry: SettingSearchEntry) => void;
  onOpenSection: (key: SettingsSectionKey) => void;
  renderSummary: (key: SettingsSectionKey) => React.ReactNode;
  renderNavMeta: (key: SettingsSectionKey) => React.ReactNode;
  versionFooter: React.ReactNode;
}

export function SettingsMobileHome({
  visibleSections,
  searchQuery,
  onSearchQueryChange,
  searchResults,
  onSelectSearchResult,
  onOpenSection,
  renderSummary,
  renderNavMeta,
  versionFooter,
}: SettingsMobileHomeProps) {
  return (
    <div
      className="settings-mobile-home"
      data-testid="settings-mobile-home"
      aria-label="قائمة أقسام الإعدادات"
    >
      <SettingsSearchBar
        query={searchQuery}
        onQueryChange={onSearchQueryChange}
        results={searchResults}
        onSelectResult={onSelectSearchResult}
      />

      <nav className="settings-mobile-groups" aria-label="أقسام الإعدادات">
        {NAV_GROUPS.map((group) => {
          const items = visibleSections.filter(
            (sec) => sec.groupId === group.id,
          );
          if (items.length === 0) return null;
          return (
            <div
              key={group.id}
              className="settings-mobile-group"
              data-testid={`settings-nav-group-${group.id}`}
              role="group"
              aria-labelledby={`settings-mobile-group-label-${group.id}`}
            >
              <span
                id={`settings-mobile-group-label-${group.id}`}
                className="settings-nav-group-label"
              >
                {group.label}
              </span>
              <div className="settings-mobile-group-card">
                {items.map((sec) => {
                  const summary = renderSummary(sec.key);
                  return (
                    <button
                      key={sec.key}
                      type="button"
                      className="settings-mobile-row"
                      data-testid={`settings-nav-${sec.key}`}
                      onClick={() => onOpenSection(sec.key)}
                    >
                      <span className="settings-mobile-row-lead">
                        <span className="settings-nav-item-icon" aria-hidden="true">
                          {sec.icon}
                        </span>
                        <span className="settings-mobile-row-copy">
                          <span className="settings-mobile-row-title">
                            {sec.navLabel}
                          </span>
                          {summary && (
                            <span className="settings-mobile-row-summary">
                              {summary}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="settings-mobile-row-trail">
                        {renderNavMeta(sec.key)}
                        <span className="settings-mobile-row-chevron" aria-hidden="true">
                          <IconChevronLeft size="sm" />
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      {versionFooter}
    </div>
  );
}
