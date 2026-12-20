import { useState } from 'react';

export const MIN_STAFF_NEEDED = 1;
export const MAX_STAFF_NEEDED = 12;

const clamp = n => Math.min(MAX_STAFF_NEEDED, Math.max(MIN_STAFF_NEEDED, n));

/**
 * The "Staff Needed" box on the Add Event page and the event edit popups.
 *
 * While typing, the box holds whatever's been typed (digits only), so it can be
 * cleared and retyped. The event gets the number clamped to 1–12 as soon as
 * there is one. Leaving the box shows the saved number again, so leaving it
 * empty keeps the last one.
 */
export function StaffNeededInput({ value, onChange, ...rest }) {
  const [draft, setDraft] = useState(null); // null = not typing, show `value`

  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      value={draft ?? String(value)}
      onChange={e => {
        const digits = e.target.value.replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 2);
        if (!digits) return setDraft('');
        const n = clamp(Number(digits));
        setDraft(Number(digits) > MAX_STAFF_NEEDED ? String(n) : digits);
        onChange(n);
      }}
      onBlur={() => setDraft(null)}
      {...rest}
    />
  );
}
