'use client';

import React, { useEffect, useState } from 'react';
import {
  CELEBRATION_EVENT_NAME,
  type CelebrationPayload,
} from '../utils/celebration';
import { IconCheck, IconCheckAll } from './icons';

interface ParticleSpec {
  id: number;
  dx: number;
  dy: number;
  rot: number;
  delay: number;
  tone: 'emerald' | 'gold' | 'teal';
  shape: 'diamond' | 'sliver';
}

const DAY_PARTICLES: readonly ParticleSpec[] = [
  { id: 1, dx: -118, dy: -26, rot: -32, delay: 0, tone: 'emerald', shape: 'diamond' },
  { id: 2, dx: -92, dy: 28, rot: 22, delay: 40, tone: 'gold', shape: 'sliver' },
  { id: 3, dx: -68, dy: -42, rot: -18, delay: 20, tone: 'teal', shape: 'sliver' },
  { id: 4, dx: -44, dy: 36, rot: 40, delay: 70, tone: 'emerald', shape: 'diamond' },
  { id: 5, dx: -18, dy: -46, rot: -12, delay: 50, tone: 'gold', shape: 'diamond' },
  { id: 6, dx: 20, dy: -44, rot: 14, delay: 30, tone: 'emerald', shape: 'sliver' },
  { id: 7, dx: 48, dy: 34, rot: -36, delay: 60, tone: 'teal', shape: 'diamond' },
  { id: 8, dx: 74, dy: -38, rot: 26, delay: 15, tone: 'gold', shape: 'sliver' },
  { id: 9, dx: 98, dy: 26, rot: -24, delay: 45, tone: 'emerald', shape: 'diamond' },
  { id: 10, dx: 122, dy: -22, rot: 34, delay: 25, tone: 'teal', shape: 'sliver' },
  { id: 11, dx: -140, dy: 8, rot: -48, delay: 80, tone: 'gold', shape: 'diamond' },
  { id: 12, dx: 142, dy: 10, rot: 46, delay: 85, tone: 'emerald', shape: 'sliver' },
];

const WEEK_PARTICLES: readonly ParticleSpec[] = [
  ...DAY_PARTICLES,
  { id: 13, dx: -162, dy: -32, rot: -55, delay: 60, tone: 'gold', shape: 'sliver' },
  { id: 14, dx: 164, dy: -30, rot: 54, delay: 65, tone: 'gold', shape: 'sliver' },
  { id: 15, dx: -130, dy: 44, rot: 38, delay: 100, tone: 'teal', shape: 'diamond' },
  { id: 16, dx: 132, dy: 46, rot: -42, delay: 110, tone: 'emerald', shape: 'diamond' },
  { id: 17, dx: -82, dy: -58, rot: -26, delay: 90, tone: 'emerald', shape: 'diamond' },
  { id: 18, dx: 84, dy: -56, rot: 28, delay: 95, tone: 'gold', shape: 'diamond' },
  { id: 19, dx: -30, dy: 50, rot: -16, delay: 120, tone: 'gold', shape: 'sliver' },
  { id: 20, dx: 32, dy: 52, rot: 18, delay: 125, tone: 'teal', shape: 'sliver' },
];

export function CelebrationLayer({
  activeView,
  isCompactNow = false,
}: {
  activeView?: string;
  isCompactNow?: boolean;
} = {}) {
  const [activeState, setActiveState] = useState<{
    payload: CelebrationPayload;
    view: string | undefined;
  } | null>(null);
  const activeViewRef = React.useRef(activeView);
  const isCompactNowRef = React.useRef(isCompactNow);
  const dismissTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  useEffect(() => {
    activeViewRef.current = activeView;
  }, [activeView]);

  React.useLayoutEffect(() => {
    isCompactNowRef.current = Boolean(isCompactNow);
  }, [isCompactNow]);

  useEffect(() => {
    if (!isCompactNow) return;
    if (dismissTimerRef.current) {
      clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
    if (typeof requestAnimationFrame === 'function') {
      const frameId = requestAnimationFrame(() => setActiveState(null));
      return () => cancelAnimationFrame(frameId);
    }
    const timer = setTimeout(() => setActiveState(null), 0);
    return () => clearTimeout(timer);
  }, [isCompactNow]);

  useEffect(() => {
    const onCelebrate = (event: Event) => {
      if (isCompactNowRef.current) return;
      const detail = (event as CustomEvent<CelebrationPayload>).detail;
      if (!detail) return;
      if (dismissTimerRef.current) {
        clearTimeout(dismissTimerRef.current);
      }
      setActiveState({ payload: detail, view: activeViewRef.current });
      const durationMs =
        detail.tier === 'week' ? 3800 : detail.tier === 'day' ? 3100 : 2500;
      dismissTimerRef.current = setTimeout(() => {
        dismissTimerRef.current = null;
        setActiveState((prev) => (prev?.payload.id === detail.id ? null : prev));
      }, durationMs);
    };

    window.addEventListener(CELEBRATION_EVENT_NAME, onCelebrate);
    return () => {
      if (dismissTimerRef.current) {
        clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = null;
      }
      window.removeEventListener(CELEBRATION_EVENT_NAME, onCelebrate);
    };
  }, []);

  const active =
    !isCompactNow && activeState && activeState.view === activeView
      ? activeState.payload
      : null;
  if (!active) return null;

  const particles =
    active.tier === 'week'
      ? WEEK_PARTICLES
      : active.tier === 'day'
        ? DAY_PARTICLES
        : [];

  return (
    <div
      className="celebration-overlay"
      aria-live="polite"
      aria-atomic="true"
    >
      <div
        key={active.id}
        className={`celebration-seal is-tier-${active.tier}`}
        data-testid="celebration-banner"
        data-tier={active.tier}
        role="status"
      >
        {particles.length > 0 && (
          <span className="celebration-particles" aria-hidden="true">
            {particles.map((p) => (
              <span
                key={p.id}
                className={`celebration-particle is-${p.tone} is-${p.shape}`}
                style={
                  {
                    '--dx': `${p.dx}px`,
                    '--dy': `${p.dy}px`,
                    '--rot': `${p.rot}deg`,
                    '--delay': `${p.delay}ms`,
                  } as React.CSSProperties
                }
              />
            ))}
          </span>
        )}
        <span className="celebration-icon-ring" aria-hidden="true">
          {active.tier === 'period' ? (
            <IconCheck size="sm" />
          ) : (
            <IconCheckAll size="sm" />
          )}
        </span>
        <span className="celebration-copy">
          <strong className="celebration-title">{active.title}</strong>
          {active.subtitle && (
            <span className="celebration-subtitle">{active.subtitle}</span>
          )}
        </span>
      </div>
    </div>
  );
}
