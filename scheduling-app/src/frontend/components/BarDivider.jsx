import { startsWhereAnotherEnds } from '../utils/scheduleUtils';

/**
 * A thin white line on the left edge of a schedule bar that starts exactly
 * where another bar of the same kind ends — two shifts, two desk turns or two
 * events back to back — so the join between them is visible. Draws nothing
 * otherwise. Put it inside the bar, which must be positioned.
 *
 * Only the later bar draws it, so a join gets one line, not two.
 */
export function BarDivider({ bars, bar }) {
  if (!startsWhereAnotherEnds(bars, bar)) return null;
  return (
    <span
      aria-hidden="true"
      style={{
        position: 'absolute', left: 0, top: 0, bottom: 0, width: 2,
        background: 'rgba(255,255,255,0.9)', zIndex: 3, pointerEvents: 'none',
      }}
    />
  );
}
