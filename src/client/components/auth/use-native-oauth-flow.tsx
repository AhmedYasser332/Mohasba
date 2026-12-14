'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  getNativeOAuthBridge,
  type NativeOAuthPurpose,
  type NativeOAuthResult,
} from '../../runtime/native-oauth-bridge';

/**
 * Shared native loopback OAuth lifecycle hook with scoped unmount cancellation
 * (only cancels when THIS hook instance owns an active flow) so StrictMode remounts
 * or sibling component unmounts never abort another caller's loopback listener.
 */
export function useNativeOAuthFlow() {
  const [oauthWaiting, setOauthWaiting] = useState(false);
  const activeFlowOwnedRef = useRef(false);

  const cancel = useCallback(() => {
    activeFlowOwnedRef.current = false;
    void getNativeOAuthBridge()?.cancelGoogleOAuth?.();
  }, []);

  useEffect(() => {
    return () => {
      if (activeFlowOwnedRef.current) {
        activeFlowOwnedRef.current = false;
        void getNativeOAuthBridge()?.cancelGoogleOAuth?.();
      }
    };
  }, []);

  const run = useCallback(
    async (params: {
      purpose: NativeOAuthPurpose;
      inviteCode?: string;
      currentPassword?: string;
    }): Promise<NativeOAuthResult | null> => {
      const bridge = getNativeOAuthBridge();
      if (!bridge) return null;
      activeFlowOwnedRef.current = true;
      setOauthWaiting(true);
      try {
        return await bridge.startGoogleOAuth(params);
      } finally {
        activeFlowOwnedRef.current = false;
        setOauthWaiting(false);
      }
    },
    [],
  );

  return { oauthWaiting, run, cancel };
}

export function NativeOAuthWaitingBar({
  waiting,
  onCancel,
}: {
  waiting: boolean;
  onCancel: () => void;
}) {
  if (!waiting) return null;
  return (
    <div
      role="status"
      data-testid="native-oauth-waiting-bar"
      className="px-3 py-2 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-xs flex flex-wrap items-center justify-between gap-2 my-2"
    >
      <span>في انتظار إتمام المصادقة عبر متصفحك...</span>
      <button
        type="button"
        className="btn btn-sm min-h-[36px]"
        onClick={onCancel}
      >
        إلغاء
      </button>
    </div>
  );
}
