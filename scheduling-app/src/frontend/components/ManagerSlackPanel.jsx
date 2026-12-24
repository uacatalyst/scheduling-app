import { useState, useEffect } from 'react';
import { managersApi } from '../utils/api';
import { AvatarFace } from './StaffFace';

const chip = background => ({
  fontSize: 10, fontWeight: 600, padding: '1px 6px', borderRadius: 4, background, color: 'white',
});

const smallButton = color => ({
  padding: '5px 12px', borderRadius: 6, fontSize: 12, fontWeight: 600, cursor: 'pointer',
  background: 'transparent', color, border: `1px solid ${color === 'var(--color-red)' ? 'var(--color-red)' : 'var(--color-border)'}`,
});

/**
 * "Managers on Slack" on Manage Staff: every manager account and the Slack
 * account it's linked to. Linked managers are who the app's Slack messages for
 * managers go to, and who the bot will treat as a manager in Slack.
 *
 * Each manager can link their own account; the owner can link anyone's. The
 * server decides (`canEdit` on each row) and enforces it.
 */
export function ManagerSlackPanel() {
  const [managers, setManagers] = useState(null);   // null = loading
  const [loadError, setLoadError] = useState('');
  // The row whose link box is open and what's typed in it.
  const [editingId, setEditingId] = useState(null);
  const [input, setInput] = useState('');
  // The last failed link or unlink, as { id, text }, shown under that row.
  const [error, setError] = useState(null);
  const [busyId, setBusyId] = useState(null);

  useEffect(() => {
    let cancelled = false;
    managersApi.list()
      .then(rows => { if (!cancelled) setManagers(rows ?? []); })
      .catch(err => { if (!cancelled) { setManagers([]); setLoadError(err.message || 'Could not load managers'); } });
    return () => { cancelled = true; };
  }, []);

  const replace = updated => setManagers(prev => prev.map(m => (m.id === updated.id ? updated : m)));

  function openLink(m) { setEditingId(m.id); setInput(''); setError(null); }
  function closeLink() { setEditingId(null); setError(null); }

  async function link(m) {
    const email = input.trim();
    if (!email) { setError({ id: m.id, text: 'Enter their Slack email or NetID' }); return; }
    setBusyId(m.id);
    setError(null);
    try {
      replace(await managersApi.linkSlack(m.id, email));
      setEditingId(null);
    } catch (err) {
      setError({ id: m.id, text: err.message || 'Could not link Slack' });
    } finally {
      setBusyId(null);
    }
  }

  async function unlink(m) {
    setBusyId(m.id);
    setError(null);
    try {
      replace(await managersApi.unlinkSlack(m.id));
    } catch (err) {
      setError({ id: m.id, text: err.message || 'Could not unlink Slack' });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mt-6 rounded-md border overflow-hidden glass-surface" style={{ borderColor: 'var(--color-border)' }}>
      <div className="px-4 py-3 text-center" style={{ borderBottom: '1px solid var(--color-border)' }}>
        <h2 className="text-base font-bold" style={{ color: 'var(--color-text)' }}>Managers on Slack</h2>
        <p className="text-xs mt-0.5" style={{ color: 'var(--color-text-dim)' }}>
          Managers linked here get the app's Slack messages meant for managers
        </p>
      </div>

      {managers === null ? (
        <div className="p-4 text-center text-sm" style={{ color: 'var(--color-text-dim)' }}>Loading…</div>
      ) : loadError ? (
        <div className="p-4 text-center text-sm" style={{ color: '#f07070' }}>{loadError}</div>
      ) : managers.map((m, i) => {
        const linked = Boolean(m.slackUserId);
        const editing = editingId === m.id;
        const busy = busyId === m.id;
        return (
          <div key={m.id} className="px-4 py-3"
            style={{ borderBottom: i < managers.length - 1 ? '1px solid var(--color-border)' : 'none' }}>
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shrink-0"
                style={{ background: 'var(--color-muted)', color: 'var(--color-text-dim)' }}>
                <AvatarFace url={m.avatarUrl} name={m.name} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium flex items-center gap-1.5 min-w-0" style={{ color: 'var(--color-text)' }}>
                  <span className="truncate">{m.name}</span>
                  {m.isMe && <span style={chip('var(--color-button)')}>You</span>}
                  {m.owner && <span style={chip('var(--color-accent)')}>Owner</span>}
                </div>
                <div className="text-xs truncate" style={{ color: 'var(--color-text-dim)', opacity: linked ? 1 : 0.7 }}>
                  {linked ? `Linked to ${m.slackName || 'Slack'}` : 'Not linked to Slack'}
                </div>
              </div>
              {m.canEdit && !editing && (
                <div className="flex items-center gap-2 shrink-0">
                  <button onClick={() => openLink(m)} disabled={busy} className="hover:opacity-80"
                    style={{ ...smallButton('var(--color-text-dim)'), opacity: busy ? 0.5 : 1 }}>
                    {linked ? 'Relink' : 'Link Slack'}
                  </button>
                  {linked && (
                    <button onClick={() => unlink(m)} disabled={busy} className="hover:opacity-80"
                      style={{ ...smallButton('var(--color-red)'), opacity: busy ? 0.5 : 1 }}>
                      {busy ? 'Unlinking…' : 'Unlink'}
                    </button>
                  )}
                </div>
              )}
            </div>

            {editing && (
              <div className="mt-3 lg:pl-11">
                <div className="flex gap-2">
                  <input
                    autoFocus
                    type="text"
                    inputMode="email"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Slack email or NetID"
                    value={input}
                    onChange={e => { setInput(e.target.value); setError(null); }}
                    onKeyDown={e => { if (e.key === 'Enter') link(m); if (e.key === 'Escape') closeLink(); }}
                    style={{
                      flex: 1, minWidth: 0, padding: '6px 8px', borderRadius: 6, fontSize: 13,
                      background: 'var(--color-muted)', border: '1px solid var(--color-border)', color: 'var(--color-text)',
                    }}
                  />
                  <button onClick={() => link(m)} disabled={busy} className="hover:opacity-80"
                    style={{ ...smallButton('var(--color-text)'), background: 'var(--color-muted)', opacity: busy ? 0.6 : 1 }}>
                    {busy ? 'Linking…' : 'Link'}
                  </button>
                  <button onClick={closeLink} disabled={busy} className="hover:opacity-80"
                    style={smallButton('var(--color-text-dim)')}>
                    Cancel
                  </button>
                </div>
                <p className="text-xs mt-1.5" style={{ color: 'var(--color-text-dim)' }}>
                  Their Slack email, or a NetID to try @arizona.edu and @email.arizona.edu
                </p>
              </div>
            )}
            {error?.id === m.id && (
              <div className="text-xs mt-2 lg:pl-11" style={{ color: 'var(--color-red)' }}>{error.text}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}
