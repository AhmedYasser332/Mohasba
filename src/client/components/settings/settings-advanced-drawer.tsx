'use client';

import React, {
  createContext,
  useContext,
  useId,
  useState,
} from 'react';
import { IconChevronDown } from '../icons';
import type { SettingsSectionKey } from './settings-nav-config';

export interface PendingSettingJump {
  settingId: string;
  targetSelector?: string;
  drawerId?: string;
  nonce: number;
}

export interface UnsavedGuardState {
  isDirty: boolean;
  message: string;
}

export interface SettingsNavigationContextValue {
  activeSection: SettingsSectionKey;
  isCompactViewport: boolean;
  hideDesktopOnlyControls: boolean;
  pendingJump: PendingSettingJump | null;
  clearPendingJump: (nonce?: number) => void;
  navigateToSection: (
    sectionKey: SettingsSectionKey,
    options?: { jump?: Omit<PendingSettingJump, 'nonce'> },
  ) => boolean;
  setUnsavedGuard: (guard: UnsavedGuardState | null) => void;
}

const DEFAULT_NAV_CONTEXT: SettingsNavigationContextValue = {
  activeSection: 'general',
  isCompactViewport: false,
  hideDesktopOnlyControls: false,
  pendingJump: null,
  clearPendingJump: () => {},
  navigateToSection: () => false,
  setUnsavedGuard: () => {},
};

const SettingsNavigationContext =
  createContext<SettingsNavigationContextValue>(DEFAULT_NAV_CONTEXT);

export function SettingsNavigationProvider({
  value,
  children,
}: {
  value: SettingsNavigationContextValue;
  children: React.ReactNode;
}) {
  return (
    <SettingsNavigationContext.Provider value={value}>
      {children}
    </SettingsNavigationContext.Provider>
  );
}

export function useSettingsNavigation(): SettingsNavigationContextValue {
  return useContext(SettingsNavigationContext);
}

export interface SettingsAdvancedDrawerProps {
  id: string;
  title: string;
  subtitle?: string;
  modifiedCount?: number;
  variant?: 'default' | 'danger';
  defaultOpen?: boolean;
  children: React.ReactNode;
}

export function SettingsAdvancedDrawer({
  id,
  title,
  subtitle,
  modifiedCount,
  variant = 'default',
  defaultOpen = false,
  children,
}: SettingsAdvancedDrawerProps) {
  const { pendingJump } = useSettingsNavigation();
  // Evaluated once on mount so live edits inside the drawer never collapse it mid-edit
  const [open, setOpen] = useState<boolean>(
    () => Boolean(defaultOpen) || pendingJump?.drawerId === id,
  );
  const [handledJumpNonce, setHandledJumpNonce] = useState<number | null>(() =>
    pendingJump?.drawerId === id ? pendingJump.nonce : null,
  );
  const autoId = useId();
  const bodyId = `settings-drawer-body-${id}-${autoId}`;

  if (
    pendingJump &&
    pendingJump.drawerId === id &&
    pendingJump.nonce !== handledJumpNonce
  ) {
    setHandledJumpNonce(pendingJump.nonce);
    if (!open) {
      setOpen(true);
    }
  }

  const isDanger = variant === 'danger';
  const showModified =
    !isDanger && typeof modifiedCount === 'number' && modifiedCount > 0;

  return (
    <section
      className={`settings-drawer ${isDanger ? 'is-danger' : ''} ${open ? 'is-open' : ''}`}
      data-testid={`settings-drawer-${id}`}
    >
      <button
        type="button"
        className={`settings-drawer-trigger ${isDanger ? 'is-danger' : ''} ${open ? 'is-open' : ''}`}
        data-testid={`settings-drawer-${id}-trigger`}
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="settings-drawer-heading">
          <span className="settings-drawer-title">{title}</span>
          {subtitle && (
            <span className="settings-drawer-subtitle">{subtitle}</span>
          )}
        </span>

        <span className="settings-drawer-trail">
          {showModified && (
            <span
              className="settings-drawer-badge nums"
              data-testid={`settings-drawer-${id}-modified`}
            >
              مُخصّص ({modifiedCount})
            </span>
          )}
          <span className="settings-drawer-chevron" aria-hidden="true">
            <IconChevronDown size="sm" />
          </span>
        </span>
      </button>

      {open && (
        <div
          id={bodyId}
          className="settings-drawer-body"
          data-testid={`settings-drawer-${id}-body`}
        >
          {children}
        </div>
      )}
    </section>
  );
}
