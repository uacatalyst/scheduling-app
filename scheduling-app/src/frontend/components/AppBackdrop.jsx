import { memo } from "react";
import PixelSnow from "./PixelSnow";

// The pixel weather that fills the page background behind everything: snow,
// rain, falling leaves or fireflies, moving on to the next each time the page
// is loaded.
//
// It only shows in the gaps between the panes: each pane, the sidebar and the top
// bar paint their own (near-)opaque surface over it. It plays on pure black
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

// The shared look; each weather below overrides whatever it needs to.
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
    density: 0.45,
    speed: 7.5,
    flakeSize: 1.4,
    sway: 0,
    twinkle: 0,
    accumulate: false,
  },
  // Leaves in warm colors, swinging wide side to side and fluttering as they
  // come down, piling into mottled leaf litter at the bottom. Fewer than snow
  // and tipped toward bigger ones; more opaque, since color on black reads
  // darker than white does.
  leaves: {
    variant: "leaf",
    palette: ["#ff8a3d", "#ffb347", "#e8553a", "#ffd25e", "#c97b3d"],
    density: 0.2,
    speed: 0.35,
    flakeSize: 1.3,
    sway: 1.6,
    wind: 0.35,
    twinkle: 0,
    tumble: true,
    accumulate: true,
    opacity: 0.9,
  },
  // A sparse scatter of yellow-green dots meandering in every direction, each
  // slowly glowing up and fading out. Less depth dimming than the others so the
  // far, small ones still show, and a stronger glow for the soft halo.
  fireflies: {
    variant: "round",
    color: "#dcff70",
    motion: "wander",
    blink: 1,
    density: 0.07,
    speed: 0.6,
    flakeSize: 1,
    depth: 0.5,
    sway: 0,
    wind: 0,
    twinkle: 0,
    accumulate: false,
    brightness: 1.5,
    glow: 1.8,
    opacity: 0.9,
  },
};

// Picked once per page load (module level): the next one in this order after
// the previous load's, remembered in localStorage, so each refresh moves on to
// the next. If storage is unavailable (private mode, blocked storage) it picks
// one at random.
//
// To show a particular one, add ?weather=<name> to the URL (e.g.
// ?weather=leaves) and reload; that doesn't move the rotation along.
const ROTATION = ["snow", "rain", "leaves", "fireflies"];
const STORAGE_KEY = "catalyst.backdropWeather";
const weather = (() => {
  const preview = new URLSearchParams(window.location.search).get("weather");
  if (preview && Object.hasOwn(WEATHER, preview)) return preview;
  try {
    // An unknown or missing value gives -1, so it starts over at snow.
    const previous = ROTATION.indexOf(localStorage.getItem(STORAGE_KEY));
    const next = ROTATION[(previous + 1) % ROTATION.length];
    localStorage.setItem(STORAGE_KEY, next);
    return next;
  } catch {
    return ROTATION[Math.floor(Math.random() * ROTATION.length)];
  }
})();

export const AppBackdrop = memo(function AppBackdrop() {
  return (
    <div className="app-backdrop" aria-hidden="true">
      <PixelSnow {...SHARED} {...WEATHER[weather]} />
    </div>
  );
});
