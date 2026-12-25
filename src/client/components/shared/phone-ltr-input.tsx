'use client';

import React from 'react';

const COUNTRY_CODES: ReadonlyArray<{ code: string; label: string }> = [
  { code: '+20', label: '+20 (EG)' },
  { code: '+966', label: '+966 (SA)' },
  { code: '+971', label: '+971 (AE)' },
  { code: '+965', label: '+965 (KW)' },
  { code: '+974', label: '+974 (QA)' },
  { code: '+973', label: '+973 (BH)' },
  { code: '+968', label: '+968 (OM)' },
  { code: '+962', label: '+962 (JO)' },
  { code: '+212', label: '+212 (MA)' },
  { code: '+213', label: '+213 (DZ)' },
  { code: '+216', label: '+216 (TN)' },
  { code: '+90', label: '+90 (TR)' },
  { code: '+44', label: '+44 (UK)' },
  { code: '+1', label: '+1 (US/CA)' },
  { code: '+49', label: '+49 (DE)' },
];

export function splitPhoneE164(raw: string | null | undefined): {
  countryCode: string;
  localNumber: string;
} {
  const clean = (raw ?? '').trim().replace(/[\s()-]/g, '');
  if (!clean) return { countryCode: '+20', localNumber: '' };
  const sorted = [...COUNTRY_CODES].sort((a, b) => b.code.length - a.code.length);
  for (const item of sorted) {
    if (clean.startsWith(item.code)) {
      return {
        countryCode: item.code,
        localNumber: clean.slice(item.code.length).replace(/\D/g, ''),
      };
    }
  }
  if (clean.startsWith('+')) {
    const m = /^(\+\d{1,3})(\d*)$/.exec(clean);
    if (m) {
      return { countryCode: m[1]!, localNumber: m[2]! };
    }
  }
  return { countryCode: '+20', localNumber: clean.replace(/\D/g, '') };
}

export function combinePhoneE164(
  countryCode: string,
  localNumber: string,
): string | null {
  const digits = localNumber.replace(/\D/g, '').replace(/^0+/, '');
  if (!digits) return null;
  const normalizedCode = countryCode.startsWith('+')
    ? countryCode
    : `+${countryCode.replace(/\D/g, '')}`;
  return `${normalizedCode}${digits}`;
}

interface PhoneLtrInputProps {
  countryCode: string;
  localNumber: string;
  disabled?: boolean;
  id?: string;
  testIdPrefix?: string;
  onCountryCodeChange: (code: string) => void;
  onLocalNumberChange: (digits: string) => void;
}

/**
 * Fixed-LTR phone input: country code selector strictly on the LEFT,
 * phone number input strictly on the RIGHT (invariant across RTL & LTR UIs).
 */
export function PhoneLtrInput({
  countryCode,
  localNumber,
  disabled,
  id,
  testIdPrefix = 'whatsapp-phone',
  onCountryCodeChange,
  onLocalNumberChange,
}: PhoneLtrInputProps) {
  const hasOption = COUNTRY_CODES.some((c) => c.code === countryCode);
  return (
    <div
      dir="ltr"
      className="flex items-stretch gap-2 w-full"
      data-testid={`${testIdPrefix}-row`}
    >
      <select
        aria-label="كود الدولة"
        className="field-select nums min-h-[44px] w-[112px] shrink-0"
        data-testid={`${testIdPrefix}-country`}
        disabled={disabled}
        value={countryCode}
        onChange={(e) => onCountryCodeChange(e.target.value)}
      >
        {!hasOption && <option value={countryCode}>{countryCode}</option>}
        {COUNTRY_CODES.map((opt) => (
          <option key={opt.code} value={opt.code}>
            {opt.label}
          </option>
        ))}
      </select>
      <input
        id={id}
        type="tel"
        inputMode="tel"
        dir="ltr"
        autoComplete="tel-national"
        className="field-input nums flex-1 min-w-0 min-h-[44px]"
        data-testid={`${testIdPrefix}-number`}
        placeholder="1012345678"
        maxLength={15}
        disabled={disabled}
        value={localNumber}
        onChange={(e) =>
          onLocalNumberChange(e.target.value.replace(/[^\d\s-]/g, ''))
        }
      />
    </div>
  );
}
