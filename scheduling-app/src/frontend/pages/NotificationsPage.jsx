import { useState } from 'react';
import { useNotifications } from '../context/NotificationsContext';
import { useRequests } from '../context/RequestsContext';
import { useAuth } from '../context/AuthContext';
import { RippleButton } from '../components/RippleButton';
import { ShiftBoardVolunteers } from '../components/ShiftBoardVolunteers';

const TYPE_CONFIG = {
  coverage:      { label: 'Coverage',      dot: 'rgb(33, 111, 138)', bg: 'rgba(33, 111, 138, 0.12)',  border: 'rgba(33, 111, 138, 0.3)'  },
  shift_change:  { label: 'Shift Change',  dot: '#c89438', bg: 'rgba(200, 148, 56, 0.12)',  border: 'rgba(200, 148, 56, 0.3)'  },
  // Losing a shift is a different kind of news from having one moved — red
  // rather than amber, because it's something taken away rather than adjusted.
  shift_removed: { label: 'Dropped Shift', dot: '#c84040', bg: 'rgba(200, 64, 64, 0.12)',   border: 'rgba(200, 64, 64, 0.3)'   },
  // Purple, matching how event bars are drawn in the schedule editors. Losing one
  // is muted rather than alarming — it's work taken off your plate, not a problem.
  event_assigned:  { label: 'Event Assigned', dot: '#a080e0', bg: 'rgba(124, 92, 191, 0.14)', border: 'rgba(124, 92, 191, 0.35)' },
  event_unassigned:{ label: 'Event Removed',  dot: 'var(--color-text-dim)', bg: 'var(--color-muted)', border: 'var(--color-border)' },
  approval:      { label: 'Approval',      dot: '#4a7c5e', bg: 'rgba(74, 124, 94, 0.12)',   border: 'rgba(74, 124, 94, 0.3)'   },
  availability:  { label: 'Availability',  dot: '#7ab0d8', bg: 'rgba(122, 176, 216, 0.12)', border: 'rgba(122, 176, 216, 0.3)' },
};

// Every field here is read unguarded when a card renders, so an unrecognised type
// would take the whole notifications page down rather than look slightly wrong.
const FALLBACK_CONFIG = {
  label: 'Update', dot: 'var(--color-text-dim)',
  bg: 'var(--color-muted)', border: 'var(--color-border)',
};


function formatRelativeTime(date) {
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1)   return 'Just now';
  if (diffMin < 60)  return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24)   return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

// What a card lets you do, if anything: the manager decides anything pending,
// and whoever raised a request can take it back before then.
function actionModeFor(request, user) {
  if (!request) return null;

  // A shift board post: the poster can take it down only while it's still on
  // the board; once picked up it's the manager's to decide.
  if (request.type === 'pickup') {
    if (request.status === 'open') return request.staffId === user?.staffId ? 'requester' : null;
    if (request.status === 'pending') return user?.role === 'manager' ? 'manager' : null;
    return null;
  }

  // A drop request: its requester can withdraw it, the manager decides it.
  if (request.status !== 'pending') return null;
  if (request.staffId === user?.staffId) return 'requester';
  return user?.role === 'manager' ? 'manager' : null;
}

function NotificationCard({ notif, onDismiss, onApprove, onDeny, onWithdraw, user, request, volunteers }) {
  const cfg = TYPE_CONFIG[notif.type] ?? FALLBACK_CONFIG;
  const requestStatus = request?.status ?? null;
  const mode = notif.requestId != null ? actionModeFor(request, user) : null;
  const isManager = user?.role === 'manager';

  return (
    <div
      className="flex gap-4 p-4 rounded-xl border transition-all"
      style={{
        background: notif.read ? 'var(--color-surface)' : cfg.bg,
        borderColor: notif.read ? 'var(--color-border)' : cfg.border,
        opacity: notif.read ? 0.7 : 1,
      }}
    >
      <div className="pt-1 shrink-0">
        <div
          className="w-2 h-2 rounded-full mt-0.5"
          style={{ background: notif.read ? 'transparent' : cfg.dot }}
        />
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-start justify-between gap-3 mb-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>
              {notif.title}
            </span>
            <span
              className="text-xs px-2 py-0.5 rounded-full font-medium"
              style={{ background: cfg.bg, color: cfg.dot, border: `1px solid ${cfg.border}` }}
            >
              {cfg.label}
            </span>
            {requestStatus === 'approved' && (
              <span
                className="text-xs px-2 py-0.5 rounded-full font-medium"
                style={{ background: 'rgba(74,124,94,0.15)', color: '#6ab888', border: '1px solid rgba(74,124,94,0.4)' }}
              >
                ✓ Approved
              </span>
            )}
            {requestStatus === 'denied' && (
              <span
                className="text-xs px-2 py-0.5 rounded-full font-medium"
                style={{ background: 'rgba(200,64,64,0.15)', color: '#f07070', border: '1px solid rgba(200,64,64,0.4)' }}
              >
                ✕ Denied
              </span>
            )}
            {requestStatus === 'open' && (
              <span
                className="text-xs px-2 py-0.5 rounded-full font-medium"
                style={{ background: 'var(--color-today-chip)', color: 'var(--color-today)', border: '1px solid var(--color-today)' }}
              >
                On the board
              </span>
            )}
            {requestStatus === 'withdrawn' && (
              <span
                className="text-xs px-2 py-0.5 rounded-full font-medium"
                style={{ background: 'var(--color-muted)', color: 'var(--color-text-dim)', border: '1px solid var(--color-border)' }}
              >
                ↩ Withdrawn
              </span>
            )}
            {requestStatus === 'pending' && !isManager && (
              <span
                className="text-xs px-2 py-0.5 rounded-full font-medium"
                style={{ background: 'rgba(200,148,56,0.15)', color: '#d8a848', border: '1px solid rgba(200,148,56,0.4)' }}
              >
                Awaiting manager
              </span>
            )}
          </div>
          <span className="text-xs shrink-0 mt-0.5" style={{ color: 'var(--color-text-dim)' }}>
            {formatRelativeTime(notif.timestamp)}
          </span>
        </div>

        <p className="text-sm leading-relaxed mb-2" style={{ color: 'var(--color-text-dim)' }}>
          {notif.message}
        </p>

        {/* A Slack shift board posting: everyone who volunteered on it, each
            with their own Approve and Deny. */}
        {volunteers && isManager && (
          <ShiftBoardVolunteers requests={volunteers} onApprove={onApprove} onDeny={onDeny} />
        )}

        {mode === 'requester' && (
          <div className="flex gap-2 mb-2">
            <button
              onClick={() => onWithdraw(notif.requestId)}
              className="text-xs px-3 py-1.5 rounded cursor-pointer hover:opacity-80 transition-opacity font-medium"
              style={{ background: 'var(--color-muted)', color: 'var(--color-text-dim)', border: '1px solid var(--color-border)' }}
            >
              {request?.type === 'pickup' ? '↩ Take down' : '↩ Withdraw request'}
            </button>
          </div>
        )}

        {mode && mode !== 'requester' && (
          <div className="flex gap-2 mb-2">
            <button
              onClick={() => onApprove(notif.requestId)}
              className="text-xs px-3 py-1.5 rounded cursor-pointer hover:opacity-80 transition-opacity font-medium"
              style={{ background: 'rgba(74,124,94,0.2)', color: '#6ab888', border: '1px solid rgba(74,124,94,0.4)' }}
            >
              ✓ Approve
            </button>
            <button
              onClick={() => onDeny(notif.requestId)}
              className="text-xs px-3 py-1.5 rounded cursor-pointer hover:opacity-80 transition-opacity font-medium"
              style={{ background: 'rgba(200,64,64,0.15)', color: '#f07070', border: '1px solid rgba(200,64,64,0.4)' }}
            >
              ✕ Deny
            </button>
          </div>
        )}

        <div className="flex items-center justify-end">
          <button
            onClick={() => onDismiss(notif.id)}
            className="text-xs px-2 py-1 rounded cursor-pointer hover:opacity-80 transition-opacity"
            style={{ color: 'var(--color-accent-bright)', background: 'transparent', border: 'none' }}
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
}

export default function NotificationsPage() {
  const { notifications, dismiss, dismissAll } = useNotifications();
  const { requests, withdrawRequest, approveRequest, denyRequest } = useRequests();
  const { user } = useAuth();
  const [actionError, setActionError] = useState('');

  function requestFor(notif) {
    if (notif.requestId == null) return null;
    return requests.find(r => r.id === notif.requestId) ?? null;
  }

  // Everyone who volunteered on a Slack shift board posting, for its card.
  function volunteersFor(notif) {
    if (!notif.slackItemId) return null;
    return requests.filter(r => r.slack?.itemId === notif.slackItemId);
  }

  // `hours` only for a Slack volunteer: what the manager set on their row.
  async function handleApprove(id, hours) {
    setActionError('');
    const req = requests.find(r => r.id === id);
    // A Slack posting's card can have more people on it, so it stays.
    const isPickup = req?.type === 'pickup' && !req.slack;
    try {
      await approveRequest(id, { hours });
      // An approved shift pickup needs nothing more from the manager, so its
      // card clears itself. Only after the approval went through — if it threw,
      // the card stays so they can see what failed and try again.
      if (isPickup) {
        notifications.filter(n => n.requestId === id).forEach(n => dismiss(n.id));
      }
    } catch (err) {
      setActionError(err?.message || 'Could not fully apply that approval. It may not have saved — please refresh and try again.');
    }
  }

  async function handleDeny(id) {
    setActionError('');
    try {
      await denyRequest(id);
    } catch (err) {
      setActionError(err?.message || 'Could not update that request. Please refresh and try again.');
    }
  }

  async function handleWithdraw(id) {
    setActionError('');
    try {
      await withdrawRequest(id);
    } catch {
      setActionError('Could not withdraw that request — it may have just been decided. Please refresh.');
    }
  }

  return (
    <div>
      {/* Header. On a phone it's one centred line — the title with a small
          Dismiss all beside it — and the description is left out. Desktop
          centres the title and description, with the full-size button pinned
          to the far end; the side padding keeps a long description clear of it. */}
      <div
        className="relative flex items-center justify-center gap-3 p-5 rounded-md border glass-surface"
        style={{ borderColor: 'var(--color-border)' }}
      >
        <div className="lg:text-center lg:px-32">
          <h2 className="text-xl font-bold" style={{ color: 'var(--color-text)' }}>
            Notifications
          </h2>
          <p className="text-sm mt-1 hidden lg:block" style={{ color: 'var(--color-text-dim)' }}>
            Shift changes, coverage requests, new events, and alerts
          </p>
        </div>
        {notifications.length > 0 && (
          <div className="shrink-0 lg:absolute lg:right-5 lg:top-1/2 lg:-translate-y-1/2">
            <RippleButton onClick={dismissAll} className="text-xs px-2.5 py-1 lg:text-sm lg:px-4 lg:py-2 rounded-lg">
              Dismiss all
            </RippleButton>
          </div>
        )}
      </div>

      <div style={{ height: 1, background: 'var(--color-accent)', opacity: 0.5, margin: '14px 0' }} />

      {actionError && (
        <div
          className="mb-3 px-4 py-3 rounded-lg border text-sm"
          style={{ background: 'rgba(200,64,64,0.12)', borderColor: 'var(--color-red)', color: '#f07070' }}
        >
          {actionError}
        </div>
      )}

      {/* Notification list */}
      <div className="flex flex-col gap-3">
        {notifications.map(n => (
          <NotificationCard
            key={n.id}
            notif={n}
            onDismiss={dismiss}
            onApprove={handleApprove}
            onDeny={handleDeny}
            onWithdraw={handleWithdraw}
            user={user}
            request={requestFor(n)}
            volunteers={volunteersFor(n)}
          />
        ))}
      </div>
    </div>
  );
}
