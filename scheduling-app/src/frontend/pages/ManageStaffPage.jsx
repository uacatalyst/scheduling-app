import { useState, useEffect, useMemo } from 'react';
import { useScheduleContext } from '../context/ScheduleContext';
import { studioHours } from '../../data/mockData';
import { authApi, availabilityApi } from '../utils/api';
import { RippleButton } from '../components/RippleButton';
import { ManagersPanel } from '../components/ManagersPanel';
import { ManagerSlackPanel } from '../components/ManagerSlackPanel';
import { useAuth } from '../context/AuthContext';
import { StaffFace } from '../components/StaffFace';

const emptyForm = { name: '', username: '', maxHoursPerWeek: '' };

// The date an availability submission landed — day and year, no clock time. What
// matters to a manager is which term it came from, not what minute it arrived.
function formatSubmittedAt(value) {
  const when = new Date(value);
  if (Number.isNaN(when.getTime())) return null;
  return when.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
  });
}

// 'Jamie T.' → jamie.t  (suggested default username)
function suggestUsername(name) {
  return name.toLowerCase().replace(/\./g, '').trim().replace(/\s+/g, '.');
}

export default function ManageStaffPage() {
  const { staff, addStaff, removeStaff, updateStaffMaxHours, updateStaffName, linkStaffSlack, unlinkStaffSlack } = useScheduleContext();
  const { user } = useAuth();
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState(null);
  // The person the Remove confirmation is asking about, while it's open.
  const [confirmRemove, setConfirmRemove] = useState(null);
  // Availability lives in its own collection, so it has to be fetched
  // separately from the roster. Only submittedAt is used here.
  const [availabilityRows, setAvailabilityRows] = useState(null);   // null = loading
  useEffect(() => {
    let cancelled = false;
    availabilityApi.getAll()
      .then(rows => { if (!cancelled) setAvailabilityRows(rows ?? []); })
      // A failed fetch shows nothing rather than claiming nobody has submitted.
      .catch(() => { if (!cancelled) setAvailabilityRows([]); });
    return () => { cancelled = true; };
  }, []);

  const submittedByStaffId = useMemo(() => {
    const map = new Map();
    (availabilityRows ?? []).forEach(r => {
      if (r?.staffId != null && r.submittedAt) map.set(r.staffId, r.submittedAt);
    });
    return map;
  }, [availabilityRows]);
  const [resettingId, setResettingId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editValue, setEditValue] = useState('');
  const [editError, setEditError] = useState('');
  // Set after adding an employee → shows their username + one-time temp password.
  // Errors from the per-row actions (reset / remove), shown inline above the
  // list rather than in a browser alert.
  const [actionError, setActionError] = useState('');
  const [inviteResult, setInviteResult] = useState(null);
  // { id, name, original } while the rename dialog is open.
  const [renaming, setRenaming] = useState(null);
  const [renameError, setRenameError] = useState('');
  const [renameSaving, setRenameSaving] = useState(false);
  // The Slack part of the same dialog. Linking saves straight away, apart from
  // the name's Save button, so the result (whose photo it found) shows at once.
  const [slackInput, setSlackInput] = useState('');
  const [slackError, setSlackError] = useState('');
  const [slackBusy, setSlackBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  function openForm() { setForm(emptyForm); setError(''); setFormOpen(true); }
  function closeForm() { setFormOpen(false); }

  async function handleAdd() {
    const name = form.name.trim();
    // Default the username from the name if the manager left it blank.
    const username = (form.username.trim() || suggestUsername(name)).toLowerCase();
    if (!name) { setError('Name is required'); return; }
    if (staff.some(s => s.name.toLowerCase() === name.toLowerCase())) {
      setError('A staff member with this name already exists'); return;
    }
    if (!username || /\s/.test(username)) {
      setError('A username is required (no spaces) — it becomes their login'); return;
    }
    const maxHoursPerWeek = parseFloat(form.maxHoursPerWeek);
    if (form.maxHoursPerWeek === '' || Number.isNaN(maxHoursPerWeek) || maxHoursPerWeek <= 0) {
      setError('Max hours per week is required'); return;
    }
    setSaving(true);
    try {
      const created = await addStaff({
        name,
        shiftStart: studioHours.open,
        shiftEnd: studioHours.close,
        maxHoursPerWeek,
      });
      // Create their login account and get the one-time temp password to hand off.
      const account = await authApi.provision({ username, name, staffId: created.id, role: 'employee' });
      setFormOpen(false);
      setCopied(false);
      setInviteResult({ title: `${name} is on the roster`, username: account.username, tempPassword: account.tempPassword });
    } catch (err) {
      setError(err.message || 'Failed to add staff member');
    } finally {
      setSaving(false);
    }
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(`Username: ${inviteResult.username}\nTemporary password: ${inviteResult.tempPassword}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard blocked — the values are visible to read off anyway */ }
  }

  async function handleReset(person) {
    setResettingId(person.id);
    setActionError('');
    try {
      const account = await authApi.resetPassword(person.id);
      setCopied(false);
      setInviteResult({ title: `New password for ${person.name}`, username: account.username, tempPassword: account.tempPassword });
    } catch (err) {
      setActionError(`Couldn't reset ${person.name}'s password — ${err.message}`);
    } finally {
      setResettingId(null);
    }
  }

  async function handleRemove(person) {
    setRemovingId(person.id);
    setActionError('');
    try {
      await removeStaff(person.id);
    } catch (err) {
      // Previously this failed silently — the row just stayed put with no
      // indication anything had gone wrong.
      setActionError(`Couldn't remove ${person.name} — ${err.message}`);
    } finally {
      setRemovingId(null);
    }
  }

  function openRename(person) {
    setRenaming({ id: person.id, name: person.name, original: person.name });
    setRenameError('');
    setSlackInput('');
    setSlackError('');
  }

  async function linkSlack() {
    const email = slackInput.trim();
    if (!email) { setSlackError('Enter their Slack email or NetID'); return; }
    setSlackBusy(true);
    setSlackError('');
    try {
      await linkStaffSlack(renaming.id, email);
      setSlackInput('');
    } catch (err) {
      setSlackError(err.message || 'Could not link Slack');
    } finally {
      setSlackBusy(false);
    }
  }

  async function unlinkSlack() {
    setSlackBusy(true);
    setSlackError('');
    try {
      await unlinkStaffSlack(renaming.id);
    } catch (err) {
      setSlackError(err.message || 'Could not unlink Slack');
    } finally {
      setSlackBusy(false);
    }
  }

  async function saveRename() {
    const name = renaming.name.trim();
    if (!name) { setRenameError('Name is required'); return; }
    if (name === renaming.original) { setRenaming(null); return; }
    if (staff.some(s => s.id !== renaming.id && s.name.toLowerCase() === name.toLowerCase())) {
      setRenameError('Someone on the roster already has that name'); return;
    }
    setRenameSaving(true);
    try {
      const updated = await updateStaffName(renaming.id, name);
      // A backend from before renaming existed accepts the request but ignores
      // the name, so it "succeeds" with nothing changed. Say so rather than
      // closing as if it worked.
      if (updated?.name !== name) {
        setRenameError("The server didn't save the new name. The backend may need restarting after the last update.");
        return;
      }
      setRenaming(null);
    } catch (err) {
      setRenameError(err.message || 'Could not rename');
    } finally {
      setRenameSaving(false);
    }
  }

  function startEdit(person) {
    setEditingId(person.id);
    setEditValue(person.maxHoursPerWeek != null ? String(person.maxHoursPerWeek) : '');
    setEditError('');
  }

  function cancelEdit() {
    setEditingId(null);
    setEditError('');
  }

  function saveEdit(person) {
    const maxHoursPerWeek = parseFloat(editValue);
    if (editValue === '' || Number.isNaN(maxHoursPerWeek) || maxHoursPerWeek <= 0) {
      setEditError('Enter a valid number of hours'); return;
    }
    updateStaffMaxHours(person.id, maxHoursPerWeek);
    setEditingId(null);
    setEditError('');
  }

  const fieldLabel = { display: 'block', fontSize: 12, color: 'var(--color-text-dim)', marginBottom: 4 };
  const textInput = {
    width: '100%', padding: '6px 8px', borderRadius: 6, fontSize: 13, boxSizing: 'border-box',
    background: 'var(--color-muted)', border: '1px solid var(--color-border)', color: 'var(--color-text)',
  };

  return (
    <div>
      {/* Header. On a phone the title and Add Employee sit together, centred
          with a modest gap, instead of being pushed to opposite edges. */}
      <div className="flex flex-wrap items-center justify-center gap-4 lg:justify-between lg:gap-3 p-4 sm:p-5 rounded-md mb-6 border glass-surface"
        style={{ borderColor: 'var(--color-border)' }}>
        <h2 className="text-xl font-bold" style={{ color: 'var(--color-text)' }}>Manage Staff</h2>
        <RippleButton onClick={openForm} className="px-4 py-2 rounded-lg text-sm font-semibold">
          + Add Employee
        </RippleButton>
      </div>

      {actionError && (
        <div
          className="mb-3 px-4 py-3 rounded-lg border text-sm flex items-start justify-between gap-3"
          style={{ background: 'rgba(200,64,64,0.12)', borderColor: 'var(--color-red)', color: '#f07070' }}
        >
          <span>{actionError}</span>
          <button
            onClick={() => setActionError('')}
            className="cursor-pointer shrink-0"
            style={{ background: 'none', border: 'none', color: '#f07070', fontSize: 16, lineHeight: 1 }}
          >
            ×
          </button>
        </div>
      )}

      {/* Staff list */}
      <div className="rounded-md border overflow-hidden glass-surface"
        style={{ borderColor: 'var(--color-border)' }}>
        {staff.length === 0 ? (
          <div className="p-6 text-center text-sm" style={{ color: 'var(--color-text-dim)' }}>
            No staff on the roster yet
          </div>
        ) : (
          staff.map((person, i) => {
            const isEditing = editingId === person.id;
            return (
              // On a phone each person stacks, all centred: initial bubble, name
              // and the weekly limit with its Edit link on one line (the limit
              // wraps under the name only if a long name leaves no room), then
              // the three buttons, then when availability was submitted. The two
              // wrapper divs drop out of the layout there (`contents`), so their
              // children wrap as one centred row-set and the availability line
              // is moved below the buttons with order-last. Desktop keeps the
              // side-by-side row.
              <div
                key={person.id}
                className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1.5 lg:flex-nowrap lg:justify-between lg:gap-3 px-4 py-3"
                style={{ borderBottom: i < staff.length - 1 ? '1px solid var(--color-border)' : 'none' }}
              >
                <div className="contents lg:flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shrink-0"
                    style={{ background: 'var(--color-muted)', color: 'var(--color-text-dim)' }}>
                    <StaffFace id={person.id} name={person.name} />
                  </div>
                  <div className="contents lg:block min-w-0">
                    <div className="text-sm font-medium truncate min-w-0" style={{ color: 'var(--color-text)' }}>{person.name}</div>
                    {isEditing ? (
                      <div className="ml-1 flex flex-wrap justify-center items-center gap-1.5 lg:ml-0 lg:flex-nowrap lg:justify-start lg:mt-1">
                        <input
                          autoFocus
                          className="no-spinner"
                          type="number"
                          value={editValue}
                          onChange={e => { setEditValue(e.target.value); setEditError(''); }}
                          onKeyDown={e => { if (e.key === 'Enter') saveEdit(person); if (e.key === 'Escape') cancelEdit(); }}
                          style={{ ...textInput, width: 70, padding: '3px 6px', fontSize: 12 }}
                        />
                        <span className="text-xs" style={{ color: 'var(--color-text-dim)' }}>h/week</span>
                        <button onClick={() => saveEdit(person)} className="text-xs font-semibold cursor-pointer hover:opacity-80" style={{ color: 'var(--color-button)', background: 'none', border: 'none', padding: '2px 4px' }}>Save</button>
                        <button onClick={cancelEdit} className="text-xs cursor-pointer hover:opacity-80" style={{ color: 'var(--color-text-dim)', background: 'none', border: 'none', padding: '2px 4px' }}>Cancel</button>
                        {editError && <span className="text-xs" style={{ color: 'var(--color-red)' }}>{editError}</span>}
                      </div>
                    ) : (
                      <div className="ml-1 text-xs flex items-center gap-1.5 lg:ml-0 lg:mt-0.5" style={{ color: 'var(--color-text-dim)' }}>
                        <span>up to {person.maxHoursPerWeek ?? '—'}h/week</span>
                        <button
                          onClick={() => startEdit(person)}
                          className="cursor-pointer hover:opacity-80"
                          style={{ color: 'var(--color-button)', background: 'none', border: 'none', padding: 0, fontSize: 11, fontWeight: 600 }}
                        >
                          Edit
                        </button>
                      </div>
                    )}
                    {/* When this person last sent in their availability. Held
                        back until the fetch lands, so a slow request doesn't
                        flash "not submitted" at a roster that has submitted. */}
                    {availabilityRows !== null && (() => {
                      const submitted = submittedByStaffId.get(person.id);
                      const label = submitted ? formatSubmittedAt(submitted) : null;
                      return (
                        <div className="w-full order-last text-center text-xs lg:w-auto lg:order-none lg:text-left lg:mt-0.5" style={{ color: 'var(--color-text-dim)' }}>
                          {label
                            ? <>Availability submitted {label}</>
                            : <span style={{ opacity: 0.7 }}>No availability submitted</span>}
                        </div>
                      );
                    })()}
                  </div>
                </div>
                <div className="w-full flex items-center justify-center gap-2 shrink-0 lg:w-auto lg:justify-start">
                  <button
                    onClick={() => openRename(person)}
                    title="Change this employee's name or link their Slack account"
                    className="px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer hover:opacity-80 transition-opacity"
                    style={{ background: 'transparent', color: 'var(--color-text-dim)', border: '1px solid var(--color-border)' }}
                  >
                    Edit Profile
                  </button>
                  <button
                    onClick={() => handleReset(person)}
                    disabled={resettingId === person.id}
                    title="Generate a new temporary password for this employee"
                    className="px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer hover:opacity-80 transition-opacity"
                    style={{ background: 'transparent', color: 'var(--color-text-dim)', border: '1px solid var(--color-border)', opacity: resettingId === person.id ? 0.5 : 1 }}
                  >
                    {resettingId === person.id ? 'Resetting…' : 'Reset Password'}
                  </button>
                  <button
                    onClick={() => setConfirmRemove(person)}
                    disabled={removingId === person.id}
                    className="px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer hover:opacity-80 transition-opacity"
                    style={{ background: 'transparent', color: 'var(--color-red)', border: '1px solid var(--color-red)', opacity: removingId === person.id ? 0.5 : 1 }}
                  >
                    {removingId === person.id ? 'Removing…' : 'Remove'}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Every manager: which Slack account each manager is linked to. */}
      <ManagerSlackPanel />

      {/* The owner also manages the manager accounts. */}
      {user?.owner && (
        <ManagersPanel onCredentials={result => { setCopied(false); setInviteResult(result); }} />
      )}

      {/* Remove confirmation. Removing someone also deletes their login and
          availability and takes them off every schedule (routes/staff.js), so
          it takes a second click. Cancel has focus, so Enter backs out */}
      {confirmRemove && (
        <div
          className="fixed inset-0 z-[9998] flex items-center justify-center"
          style={{ background: 'rgba(0,0,0,0.6)' }}
          onClick={() => setConfirmRemove(null)}
          onKeyDown={e => { if (e.key === 'Escape') setConfirmRemove(null); }}
        >
          <div
            className="w-full max-w-sm mx-4 rounded-xl border p-5"
            style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', boxShadow: '0 8px 32px rgba(0,0,0,0.5)' }}
            onClick={e => e.stopPropagation()}
          >
            <h3 className="text-base font-bold" style={{ color: 'var(--color-text)' }}>Remove {confirmRemove.name}?</h3>
            <p className="text-sm mt-1.5 leading-snug" style={{ color: 'var(--color-text-dim)' }}>
              This deletes their login and availability and takes them off every schedule, and it can't be undone
            </p>
            <div className="flex gap-2 mt-5 justify-end">
              <button
                autoFocus
                onClick={() => setConfirmRemove(null)}
                style={{ padding: '7px 16px', borderRadius: 8, fontSize: 13, cursor: 'pointer', background: 'var(--color-muted)', color: 'var(--color-text-dim)', border: '1px solid var(--color-border)' }}
              >
                Cancel
              </button>
              <button
                onClick={() => { const person = confirmRemove; setConfirmRemove(null); handleRemove(person); }}
                style={{ padding: '7px 16px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', background: 'var(--color-red)', color: 'white', border: '1px solid var(--color-red)' }}
              >
                Remove
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rename modal */}
      {renaming && (
        <div
          className="fixed inset-0 z-[9998] flex items-center justify-center"
          style={{ background: 'rgba(0,0,0,0.6)' }}
          onClick={() => setRenaming(null)}
        >
          <div
            className="w-full max-w-sm mx-4 rounded-xl border p-5"
            style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', boxShadow: '0 8px 32px rgba(0,0,0,0.5)' }}
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold" style={{ color: 'var(--color-text)' }}>Edit Profile</h3>
              <button onClick={() => setRenaming(null)} style={{ background: 'none', border: 'none', color: 'var(--color-text-dim)', cursor: 'pointer', fontSize: 18 }}>✕</button>
            </div>
            <label style={fieldLabel}>Name</label>
            <input
              autoFocus
              type="text"
              value={renaming.name}
              onChange={e => { setRenaming(r => ({ ...r, name: e.target.value })); setRenameError(''); }}
              onKeyDown={e => { if (e.key === 'Enter') saveRename(); if (e.key === 'Escape') setRenaming(null); }}
              style={textInput}
            />
            <p className="text-xs mt-2" style={{ color: 'var(--color-text-dim)' }}>
              Their login username stays the same
            </p>
            {renameError && <div style={{ fontSize: 12, color: 'var(--color-red)', marginTop: 8 }}>{renameError}</div>}

            {/* Slack account: where their photo comes from. */}
            {(() => {
              const person = staff.find(s => s.id === renaming.id);
              const linked = Boolean(person?.slackUserId);
              return (
                <div className="mt-5 pt-4" style={{ borderTop: '1px solid var(--color-border)' }}>
                  <label style={fieldLabel}>Slack account</label>
                  {linked ? (
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shrink-0"
                        style={{ background: 'var(--color-muted)', color: 'var(--color-text-dim)' }}>
                        <StaffFace id={person.id} name={person.name} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm truncate" style={{ color: 'var(--color-text)' }}>Linked to {person.slackName || 'Slack'}</div>
                        {!person.avatarUrl && (
                          <div className="text-xs" style={{ color: 'var(--color-text-dim)' }}>Slack sent no photo, so their initials show</div>
                        )}
                      </div>
                      <button
                        onClick={unlinkSlack}
                        disabled={slackBusy}
                        className="text-xs font-semibold cursor-pointer hover:opacity-80 shrink-0"
                        style={{ color: 'var(--color-red)', background: 'none', border: 'none', padding: '2px 4px', opacity: slackBusy ? 0.5 : 1 }}
                      >
                        Unlink
                      </button>
                    </div>
                  ) : (
                    <p className="text-xs mb-2" style={{ color: 'var(--color-text-dim)' }}>
                      Not linked, so their initials show
                    </p>
                  )}
                  <div className="flex gap-2">
                    <input
                      type="text"
                      inputMode="email"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={linked ? 'Different Slack email or NetID' : 'Slack email or NetID'}
                      value={slackInput}
                      onChange={e => { setSlackInput(e.target.value); setSlackError(''); }}
                      onKeyDown={e => { if (e.key === 'Enter') linkSlack(); if (e.key === 'Escape') setRenaming(null); }}
                      style={{ ...textInput, flex: 1, minWidth: 0 }}
                    />
                    <button
                      onClick={linkSlack}
                      disabled={slackBusy}
                      className="cursor-pointer hover:opacity-80 shrink-0"
                      style={{ padding: '7px 14px', borderRadius: 8, fontSize: 13, fontWeight: 600, background: 'var(--color-muted)', color: 'var(--color-text)', border: '1px solid var(--color-border)', opacity: slackBusy ? 0.6 : 1 }}
                    >
                      {slackBusy ? 'Linking…' : linked ? 'Relink' : 'Link'}
                    </button>
                  </div>
                  <p className="text-xs mt-2" style={{ color: 'var(--color-text-dim)' }}>
                    Their Slack email, or a NetID to try @arizona.edu and @email.arizona.edu
                  </p>
                  {slackError && <div style={{ fontSize: 12, color: 'var(--color-red)', marginTop: 8 }}>{slackError}</div>}
                </div>
              );
            })()}

            <div className="flex gap-2 mt-5 justify-end">
              <button onClick={() => setRenaming(null)} style={{ padding: '7px 16px', borderRadius: 8, fontSize: 13, cursor: 'pointer', background: 'var(--color-muted)', color: 'var(--color-text-dim)', border: '1px solid var(--color-border)' }}>
                Cancel
              </button>
              <RippleButton onClick={saveRename} disabled={renameSaving}
                style={{ padding: '7px 16px', fontSize: 13, fontWeight: 600, opacity: renameSaving ? 0.6 : 1 }}>
                {renameSaving ? 'Saving…' : 'Save'}
              </RippleButton>
            </div>
          </div>
        </div>
      )}

      {/* Add employee modal */}
      {formOpen && (
        <div
          className="fixed inset-0 z-[9998] flex items-center justify-center"
          style={{ background: 'rgba(0,0,0,0.6)' }}
          onClick={closeForm}
        >
          <div
            className="w-full max-w-sm mx-4 rounded-xl border p-5"
            style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', boxShadow: '0 8px 32px rgba(0,0,0,0.5)' }}
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold" style={{ color: 'var(--color-text)' }}>Add Employee</h3>
              <button onClick={closeForm} style={{ background: 'none', border: 'none', color: 'var(--color-text-dim)', cursor: 'pointer', fontSize: 18 }}>✕</button>
            </div>

            <div className="flex flex-col gap-3">
              <div>
                <label style={fieldLabel}>Name</label>
                <input
                  autoFocus
                  type="text"
                  value={form.name}
                  onChange={e => { setForm(f => ({ ...f, name: e.target.value })); setError(''); }}
                  onKeyDown={e => e.key === 'Enter' && handleAdd()}
                  placeholder="e.g. Jamie T."
                  style={textInput}
                />
              </div>
              <div>
                <label style={fieldLabel}>Username <span style={{ color: 'var(--color-text-dim)' }}>(becomes their login)</span></label>
                <input
                  type="text"
                  value={form.username}
                  onChange={e => { setForm(f => ({ ...f, username: e.target.value })); setError(''); }}
                  onKeyDown={e => e.key === 'Enter' && handleAdd()}
                  placeholder={form.name ? suggestUsername(form.name) : 'e.g. jamie.t'}
                  autoCapitalize="none"
                  style={textInput}
                />
              </div>
              <div>
                <label style={fieldLabel}>Max Hours / Week</label>
                <input className="no-spinner" type="number" value={form.maxHoursPerWeek} onChange={e => { setForm(f => ({ ...f, maxHoursPerWeek: e.target.value })); setError(''); }} style={textInput} />
              </div>
              {error && <div style={{ fontSize: 12, color: 'var(--color-red)' }}>{error}</div>}
            </div>

            <div className="flex gap-2 mt-5 justify-end">
              <button onClick={closeForm} style={{ padding: '7px 16px', borderRadius: 8, fontSize: 13, cursor: 'pointer', background: 'var(--color-muted)', color: 'var(--color-text-dim)', border: '1px solid var(--color-border)' }}>
                Cancel
              </button>
              <button onClick={handleAdd} disabled={saving} style={{ padding: '7px 16px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', background: 'var(--color-button)', color: 'var(--color-button-text)', border: 'none', opacity: saving ? 0.6 : 1 }}>
                {saving ? 'Adding…' : 'Add Employee'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Login credentials — shown once after adding someone or resetting a password */}
      {inviteResult && (
        <div
          className="fixed inset-0 z-[9998] flex items-center justify-center"
          style={{ background: 'rgba(0,0,0,0.6)' }}
          onClick={() => setInviteResult(null)}
        >
          <div
            className="w-full max-w-sm mx-4 rounded-xl border p-5"
            style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', boxShadow: '0 8px 32px rgba(0,0,0,0.5)' }}
            onClick={e => e.stopPropagation()}
          >
            <h3 className="text-base font-bold mb-1" style={{ color: 'var(--color-text)' }}>
              {inviteResult.title}
            </h3>
            <p className="text-xs mb-4" style={{ color: 'var(--color-text-dim)' }}>
              Give them these login details. On first sign-in they'll be asked to
              set their own password (this temporary one won't work after that).
            </p>

            <div style={{ fontSize: 11, color: 'var(--color-text-dim)', marginBottom: 4 }}>Username</div>
            <div
              className="mb-3 px-3 py-2 rounded-lg border"
              style={{ background: 'var(--color-muted)', borderColor: 'var(--color-border)' }}
            >
              <span style={{ fontFamily: 'monospace', fontSize: 16, fontWeight: 700, color: 'var(--color-text)' }}>
                {inviteResult.username}
              </span>
            </div>

            <div style={{ fontSize: 11, color: 'var(--color-text-dim)', marginBottom: 4 }}>Temporary password</div>
            <div
              className="flex items-center justify-between gap-2 mb-3 px-3 py-2 rounded-lg border"
              style={{ background: 'var(--color-muted)', borderColor: 'var(--color-border)' }}
            >
              <span style={{ fontFamily: 'monospace', fontSize: 20, fontWeight: 700, letterSpacing: '0.12em', color: 'var(--color-text)' }}>
                {inviteResult.tempPassword}
              </span>
              <button
                onClick={copyCode}
                className="cursor-pointer hover:opacity-80"
                style={{ padding: '4px 10px', borderRadius: 6, fontSize: 12, fontWeight: 600, background: 'var(--color-button)', color: 'var(--color-button-text)', border: 'none' }}
              >
                {copied ? 'Copied' : 'Copy both'}
              </button>
            </div>

            <div className="text-xs mb-4" style={{ color: 'var(--color-text-dim)' }}>
              This temporary password is shown only once. If it's lost, use Reset
              Password to generate a new one.
            </div>

            <div className="flex justify-end">
              <button
                onClick={() => setInviteResult(null)}
                style={{ padding: '7px 16px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', background: 'var(--color-button)', color: 'var(--color-button-text)', border: 'none' }}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
