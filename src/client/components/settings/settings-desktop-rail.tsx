'use client';

import React from 'react';
import {
  NAV_GROUPS,
  type NavSectionDefinition,
  type SettingsSectionKey,
} from './settings-nav-config';
import { SettingsSearchBar } from './settings-search-bar';
import type { SettingSearchEntry } from './settings-search-index';

interface SettingsDesktopRailProps {
  visibleSections: readonly NavSectionDefinition[];
  activeSection: SettingsSectionKey;
  searchQuery: string;
  onSearchQueryChange: (next: string) => void;
  searchResults: readonly SettingSearchEntry[];
  onSelectSearchResult: (entry: SettingSearchEntry) => void;
  onSelectSection: (key: SettingsSectionKey) => void;
  renderNavMeta: (key: SettingsSectionKey) => React.ReactNode;
  versionFooter: React.ReactNode;
}

export function SettingsDesktopRail({
  visibleSections,
  activeSection,
  searchQuery,
  onSearchQueryChange,
  searchResults,
  onSelectSearchResult,
  onSelectSection,
  renderNavMeta,
  versionFooter,
}: SettingsDesktopRailProps) {
  return (
    <aside className="settings-rail" aria-label="أقسام الإعدادات">
      <SettingsSearchBar
        query={searchQuery}
        onQueryChange={onSearchQueryChange}
        results={searchResults}
        onSelectResult={onSelectSearchResult}
      />

      <nav className="settings-nav-groups" aria-label="قائمة الإعدادات">
        {NAV_GROUPS.map((group) => {
          const items = visibleSections.filter(
            (sec) => sec.groupId === group.id,
          );
          if (items.length === 0) return null;
          return (
            <div
              key={group.id}
              className="settings-nav-group"
              data-testid={`settings-nav-group-${group.id}`}
              role="group"
              aria-labelledby={`settings-nav-group-label-${group.id}`}
            >
              <span
                id={`settings-nav-group-label-${group.id}`}
                className="settings-nav-group-label"
              >
                {group.label}
              </span>
              <div className="settings-nav-group-card">
                {items.map((sec) => {
                  const isActive = activeSection === sec.key;
                  return (
                    <button
                      key={sec.key}
                      type="button"
                      className="settings-nav-item"
                      data-testid={`settings-nav-${sec.key}`}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => onSelectSection(sec.key)}
                    >
                      <span className="settings-nav-item-lead">
                        <span className="settings-nav-item-icon">
                          {sec.icon}
                        </span>
                        <span className="settings-nav-item-label">
                          {sec.navLabel}
                        </span>
                      </span>
                      <span className="settings-nav-meta">
                        {renderNavMeta(sec.key)}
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
    </aside>
  );
}
