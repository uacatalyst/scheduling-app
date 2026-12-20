import { useEffect } from 'react';
import { EVENT_CATEGORY_LABELS } from '../utils/eventCategory';

// The "which kind of event?" popup shown before the Add Event form: opened from
// the sidebar's Add Event tab, and by the Add Event page itself when it's
// reached without a kind (a bookmark, a typed URL). Styled like the sidebar's
// New Template picker.
export function EventKindPicker({ onPick, onCancel }) {
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div
      style={{ position: 'fixed', inset: 0, zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.55)' }}
      onClick={e => { if (e.target === e.currentTarget) onCancel(); }}
    >
      <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 14, padding: 28, width: 'min(380px, calc(100vw - 32px))', boxShadow: '0 8px 32px rgba(0,0,0,0.45)' }}>
        <h3 style={{ margin: '0 0 18px', fontSize: 16, fontWeight: 700, color: 'var(--color-text)', textAlign: 'center' }}>Add Event</h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {Object.entries(EVENT_CATEGORY_LABELS).map(([kind, label]) => (
            <button
              key={kind}
              onClick={() => onPick(kind)}
              style={{
                padding: '14px 16px', borderRadius: 10, border: '1px solid var(--color-border)',
                background: 'var(--color-muted)', cursor: 'pointer',
                fontSize: 14, fontWeight: 700, color: 'var(--color-text)',
              }}
              onMouseEnter={e => e.currentTarget.style.borderColor = 'var(--color-accent)'}
              onMouseLeave={e => e.currentTarget.style.borderColor = 'var(--color-border)'}
            >
              {label}
            </button>
          ))}
        </div>
        <div style={{ marginTop: 16, textAlign: 'right' }}>
          <button onClick={onCancel} style={{ padding: '7px 14px', borderRadius: 8, border: '1px solid var(--color-border)', background: 'transparent', color: 'var(--color-text-dim)', fontSize: 13, cursor: 'pointer' }}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
