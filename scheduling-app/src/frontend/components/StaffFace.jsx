import { createContext, useContext, useMemo, useState } from 'react';

// Staff photos (their Slack profile pictures) by staff id, from the roster.
//
// A context of its own rather than read off the schedule context: the schedule
// context changes on every edit, and the bubbles sit inside memoized schedule
// rows that would all re-render with it. This one only changes when someone's
// photo does.
const StaffPhotosContext = createContext(new Map());

export function StaffPhotosProvider({ staff, children }) {
  // A string first, so the map keeps its identity across roster updates that
  // don't touch a photo (renames, hour limits, …).
  const signature = (staff ?? [])
    .filter(s => s.avatarUrl)
    .map(s => `${s.id} ${s.avatarUrl}`)
    .join('\n');
  const photos = useMemo(() => new Map(
    signature.split('\n').filter(Boolean).map(line => {
      const space = line.indexOf(' ');
      return [Number(line.slice(0, space)), line.slice(space + 1)];
    }),
  ), [signature]);
  return <StaffPhotosContext.Provider value={photos}>{children}</StaffPhotosContext.Provider>;
}

/**
 * What goes inside a person's round bubble: their Slack photo filling it, or
 * their initials when they have no photo (or it fails to load). The bubble
 * itself — size, colour, roundness — stays with each page.
 */
export function StaffFace({ id, name }) {
  const url = useContext(StaffPhotosContext).get(id);
  return <AvatarFace url={url} name={name} />;
}

/** The same, for someone not on the roster (a manager): photo URL given directly. */
export function AvatarFace({ url, name }) {
  const [broken, setBroken] = useState(null);
  if (url && broken !== url) {
    return (
      <img
        src={url}
        alt=""
        loading="lazy"
        draggable={false}
        referrerPolicy="no-referrer"
        onError={() => setBroken(url)}
        style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover', display: 'block' }}
      />
    );
  }
  return (name ?? '').split(' ').map(n => n[0]).join('');
}
