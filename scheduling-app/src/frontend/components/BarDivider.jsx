import { startsWhereAnotherEnds, endsWhereAnotherStarts } from '../utils/scheduleUtils';

const line = side => ({
  position: 'absolute', [side]: 0, top: 0, bottom: 0, width: 2,
  background: 'rgba(255,255,255,0.9)', zIndex: 3, pointerEvents: 'none',
});

/**
 * Thin white lines on the edges of a schedule bar where it touches another bar
 * of the same kind — two shifts, two desk turns or two events back to back — so
 * the join between them is visible. Both bars mark their side of the join, so it
 * reads as a small gap. Draws nothing for a bar that touches nothing. Put it
 * inside the bar, which must be positioned.
 */
export function BarDivider({ bars, bar }) {
  const left = startsWhereAnotherEnds(bars, bar);
  const right = endsWhereAnotherStarts(bars, bar);
  if (!left && !right) return null;
  return (
    <>
      {left && <span aria-hidden="true" style={line('left')} />}
      {right && <span aria-hidden="true" style={line('right')} />}
    </>
  );
}
