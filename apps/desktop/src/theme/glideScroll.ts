/**
 * C-050 · 120Hz wheel glide for every `<Scroll>` / `<List>` (the report's `glideScroll()`, Eta's
 * `scroll-follow.ts`): Windows mouse-wheel notches (`WM_MOUSEWHEEL`, three discrete lines per notch)
 * no longer jump; nsh's Rust scroller glides each notch to where it points, eased over 100–200ms at
 * the display rate, and folds a run of notches into one motion. Precise devices (touchpads) keep
 * scrolling 1:1, and the platform's reduce-motion setting turns the glide off. Zero JS per frame:
 * it is the native `smoothWheel` of `ScrollingHostProps`, spread onto the view.
 */
import { isAppMotionReduced } from "./motion";

export interface GlideScrollProps {
  smoothWheel?: true;
}

const GLIDE_SCROLL_PROPS: GlideScrollProps = Object.freeze({ smoothWheel: true }) as GlideScrollProps;
const EMPTY_GLIDE_SCROLL_PROPS: GlideScrollProps = Object.freeze({}) as GlideScrollProps;

/** Props to spread onto a `<Scroll>` / `<List>`: `<Scroll {...glideScroll()} ...>`. Returns `{}` when motion is reduced. */
export function glideScroll(): GlideScrollProps {
  return isAppMotionReduced() ? EMPTY_GLIDE_SCROLL_PROPS : GLIDE_SCROLL_PROPS;
}
