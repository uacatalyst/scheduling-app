import { memo } from "react";
import PixelSnow from "./PixelSnow";

// The falling pixel weather that fills the page background behind everything:
// snow or rain, switching each time the page is loaded.
//
// It only shows in the gaps between the panes: each pane, the sidebar and the top
// bar paint their own (near-)opaque surface over it. It falls on pure black
// (.app-backdrop in index.css); on a browser without WebGL2 PixelSnow draws
// nothing and just the black shows.
//
// Layering: .app-backdrop (index.css) is position fixed with z-index -1. AppLayout's
// root is not a stacking context and paints no background of its own, so this
// sits above the body's --color-bg and below all in-flow content.
//
// memo with no props: AppLayout re-renders every second for the sidebar clock, and
// without it the effect would re-render (and re-apply its settings) on every tick.
//
// To remove the feature: delete this file, PixelSnow.jsx and PixelSnow.css, drop
// the <AppBackdrop /> line in layout/AppLayout.jsx, and remove the .app-backdrop
// rule from index.css.

// Same color, glow and opacity for both, so they share a look; what differs is
// the shape and the motion.
const SHARED = {
  color: "#ffffff",
  pixelSize: 2,
  glow: 0.45,
  opacity: 0.55,
  depth: 1,
  wind: 0.2,
  mouseInteraction: false,
};

const WEATHER = {
  snow: {
    variant: "snowflake",
    density: 0.6,
    speed: 0.2,
    flakeSize: 1,
    sway: 0.7,
    twinkle: 0.3,
    accumulate: true,
  },
  // Thin streaks falling fast and straight: no sway, no sparkle, and nothing
  // piling up at the bottom. Fewer drops than flakes, since at this speed a
  // snow-level count reads as a wall of static. flakeSize above 1 tips the mix
  // toward the longer, nearer streaks rather than far-off dots.
  rain: {
    variant: "rain",
    density: 0.35,
    speed: 10,
    flakeSize: 1.4,
    sway: 0,
    twinkle: 0,
    accumulate: false,
  },
};

// Picked once per page load (module level), alternating with the previous load
// so a reload always flips it. Remembered in localStorage; if that's unavailable
// (private mode, blocked storage) it falls back to a coin flip.
const STORAGE_KEY = "catalyst.backdropWeather";
const weather = (() => {
  try {
    const next = localStorage.getItem(STORAGE_KEY) === "snow" ? "rain" : "snow";
    localStorage.setItem(STORAGE_KEY, next);
    return next;
  } catch {
    return Math.random() < 0.5 ? "snow" : "rain";
  }
})();

export const AppBackdrop = memo(function AppBackdrop() {
  return (
    <div className="app-backdrop" aria-hidden="true">
      <PixelSnow {...SHARED} {...WEATHER[weather]} />
    </div>
  );
});
