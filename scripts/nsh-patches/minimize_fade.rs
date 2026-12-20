//! ANNA-RENDER-PATCH v13: smooth fade-out / fade-in transitions for window
//! minimize and restore, replacing Windows DWM's default zoom animation.
//!
//! Design:
//! - On minimize (taskbar icon click `WM_SYSCOMMAND(SC_MINIMIZE)`, title-bar
//!   minimize button `HTMINBUTTON`, `MenuRole::Minimize`, or `WindowRequest::Minimize`),
//!   we disable DWM's zoom transition (`DWMWA_TRANSITIONS_FORCEDISABLED = TRUE`),
//!   temporarily attach `WS_EX_LAYERED`, drive `LWA_ALPHA` smoothly from 1 -> 0
//!   with cubic ease-out (~140 ms) on the DWM vblank-paced `Surface` ticker, and
//!   then commit the real `ShowWindow(SW_MINIMIZE / SW_SHOWMINNOACTIVE)`.
//! - While minimized, `DWMWA_TRANSITIONS_FORCEDISABLED` stays enabled and alpha
//!   stays at 0 so restoring via ANY path (taskbar click `SC_RESTORE`,
//!   `SwitchToThisWindow`, `ShowWindowAsync`, Alt+Tab, `WindowRequest::Restore`
//!   / `Focus`, single-instance reopen) never flashes an opaque frame or plays
//!   DWM's zoom-from-taskbar animation.
//! - Right after `WM_SIZE` finishes painting the fresh restored swap-chain frame
//!   at alpha 0, we smoothly fade `LWA_ALPHA` from 0 -> 1 (~160 ms, cubic
//!   ease-out). Once alpha reaches 255, we strip `WS_EX_LAYERED` (unless the
//!   window's own attributes such as `click_through` / `box_none` require it)
//!   and re-enable DWM transitions so maximize/unmaximize/close keep native
//!   animations and steady-state DXGI Independent Flip / MPO is unaffected.
//! - Rapid interruptions (clicking taskbar icon / activating / clicking inside
//!   while fading out, or minimizing mid-fade-in) reverse seamlessly from the
//!   live interpolated alpha with proportional duration and never leave the
//!   window stuck invisible.

use std::rc::Rc;

use windows::Win32::{
    Foundation::{COLORREF, HWND},
    Graphics::Dwm::{DWMWA_TRANSITIONS_FORCEDISABLED, DwmSetWindowAttribute},
    UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GetForegroundWindow, GetWindowLongPtrW, IsIconic, IsWindow, IsWindowVisible,
        LWA_ALPHA, SW_MINIMIZE, SW_RESTORE, SW_SHOWMINNOACTIVE, SWP_HIDEWINDOW, SWP_NOMOVE,
        SWP_NOSIZE, SWP_SHOWWINDOW, SetLayeredWindowAttributes, SetWindowLongPtrW, ShowWindow,
        WINDOWPOS, WS_EX_LAYERED,
    },
};

use crate::surface::{Next, Surface};

/// Base duration of the minimize fade-out (seconds).
pub(crate) const FADE_OUT_SECS: f64 = 0.140;
/// Base duration of the restore fade-in (seconds).
pub(crate) const FADE_IN_SECS: f64 = 0.160;
/// Minimum duration when reversing mid-animation so reversals never snap.
const MIN_REVERSAL_SECS: f64 = 0.040;

/// Lifecycle phase of a window's minimize/restore fade transition.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Phase {
    /// Normal opaque state; no minimize/restore fade active.
    Idle,
    /// Fading from current opacity toward 0 before calling `ShowWindow(SW_MINIMIZE)`.
    FadingOut,
    /// Window is minimized (iconic) with DWM transitions disabled and alpha prepared at 0.
    Minimized,
    /// Window is restoring from iconic; waiting for its first post-restore paint.
    PendingRestore,
    /// Fading from current opacity toward 1 after restore.
    FadingIn,
}

/// Per-window state for minimize/restore fade transitions.
/// Stored in a `Cell` on `WindowData` so re-entrant Win32 messages never hit
/// `RefCell` borrow conflicts.
#[derive(Clone, Copy, Debug)]
pub(crate) struct FadeState {
    /// Active phase.
    pub(crate) phase: Phase,
    /// Last applied normalized opacity in `[0.0, 1.0]`.
    pub(crate) alpha: f64,
    /// Opacity at the start of the active fade segment.
    pub(crate) from_alpha: f64,
    /// Target opacity of the active fade segment.
    pub(crate) to_alpha: f64,
    /// Start timestamp on `Surface::clock()` (seconds).
    pub(crate) start_at: f64,
    /// Duration of the active fade segment (seconds).
    pub(crate) duration: f64,
    /// True when this module added `WS_EX_LAYERED` and should remove it on `Idle`.
    pub(crate) owns_layered: bool,
    /// True while `DWMWA_TRANSITIONS_FORCEDISABLED` is held `TRUE` by this module.
    pub(crate) transitions_disabled: bool,
    /// True while a frame client is registered on `Surface` for this window.
    pub(crate) ticker_registered: bool,
    /// Re-entrancy guard while committing the real Win32 minimize.
    pub(crate) committing_minimize: bool,
}

/// Outcome of advancing [`FadeState`] by one animation tick.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum TickOutcome {
    /// Nothing is animating; unregister the frame client.
    Stop,
    /// Continue animating; apply `alpha_byte` and keep `deadline`.
    Apply {
        /// Opacity byte `[0, 255]` to pass to `SetLayeredWindowAttributes`.
        alpha_byte: u8,
        /// Target end time on `Surface::clock()` (seconds).
        deadline: f64,
    },
    /// Fade-out reached 0; commit the real minimize now.
    CommitMinimize,
    /// Fade-in reached 1; restore full opacity and non-layered/DWM state.
    FinishFadeIn,
}

impl Default for FadeState {
    fn default() -> Self {
        Self::new()
    }
}

impl FadeState {
    /// Initial idle opaque state.
    pub(crate) const fn new() -> Self {
        Self {
            phase: Phase::Idle,
            alpha: 1.0,
            from_alpha: 1.0,
            to_alpha: 1.0,
            start_at: 0.0,
            duration: 0.0,
            owns_layered: false,
            transitions_disabled: false,
            ticker_registered: false,
            committing_minimize: false,
        }
    }

    /// Evaluates the current opacity at timestamp `now` without changing phase.
    pub(crate) fn sample_at(&self, now: f64) -> f64 {
        match self.phase {
            Phase::Idle => 1.0,
            Phase::Minimized | Phase::PendingRestore => 0.0,
            Phase::FadingOut | Phase::FadingIn => {
                let t = if self.duration <= 0.0 {
                    1.0
                } else {
                    ((now - self.start_at).max(0.0) / self.duration).clamp(0.0, 1.0)
                };
                let eased = ease_out_cubic(t);
                (self.from_alpha + (self.to_alpha - self.from_alpha) * eased).clamp(0.0, 1.0)
            }
        }
    }

    /// Starts (or reverses into) fade-out toward 0 at timestamp `now`.
    /// Returns `false` if already fading out or already minimized.
    pub(crate) fn begin_fade_out(&mut self, now: f64) -> bool {
        match self.phase {
            Phase::FadingOut | Phase::Minimized => return false,
            Phase::Idle => self.alpha = 1.0,
            Phase::FadingIn => self.alpha = self.sample_at(now),
            Phase::PendingRestore => self.alpha = 0.0,
        }
        let remaining = self.alpha.clamp(0.0, 1.0);
        self.duration = if remaining <= 0.001 {
            0.0
        } else {
            (FADE_OUT_SECS * remaining).clamp(MIN_REVERSAL_SECS, FADE_OUT_SECS)
        };
        self.phase = Phase::FadingOut;
        self.from_alpha = self.alpha;
        self.to_alpha = 0.0;
        self.start_at = now;
        true
    }

    /// Starts (or reverses into) fade-in toward 1 at timestamp `now`.
    /// Returns `false` if already idle or already fading in.
    pub(crate) fn begin_fade_in(&mut self, now: f64) -> bool {
        match self.phase {
            Phase::Idle | Phase::FadingIn => return false,
            Phase::FadingOut => self.alpha = self.sample_at(now),
            Phase::Minimized | Phase::PendingRestore => self.alpha = 0.0,
        }
        let remaining = (1.0 - self.alpha).clamp(0.0, 1.0);
        self.duration = if remaining <= 0.001 {
            0.0
        } else {
            (FADE_IN_SECS * remaining).clamp(MIN_REVERSAL_SECS, FADE_IN_SECS)
        };
        self.phase = Phase::FadingIn;
        self.from_alpha = self.alpha;
        self.to_alpha = 1.0;
        self.start_at = now;
        true
    }

    /// Advances the active fade segment to timestamp `now`.
    pub(crate) fn step(&mut self, now: f64) -> TickOutcome {
        match self.phase {
            Phase::FadingOut => {
                let t = if self.duration <= 0.0 {
                    1.0
                } else {
                    ((now - self.start_at).max(0.0) / self.duration).clamp(0.0, 1.0)
                };
                self.alpha = (self.from_alpha + (self.to_alpha - self.from_alpha) * ease_out_cubic(t))
                    .clamp(0.0, 1.0);
                if t >= 1.0 {
                    self.alpha = 0.0;
                    self.phase = Phase::Minimized;
                    self.ticker_registered = false;
                    TickOutcome::CommitMinimize
                } else {
                    TickOutcome::Apply {
                        alpha_byte: alpha_to_byte(self.alpha),
                        deadline: self.start_at + self.duration,
                    }
                }
            }
            Phase::FadingIn => {
                let t = if self.duration <= 0.0 {
                    1.0
                } else {
                    ((now - self.start_at).max(0.0) / self.duration).clamp(0.0, 1.0)
                };
                self.alpha = (self.from_alpha + (self.to_alpha - self.from_alpha) * ease_out_cubic(t))
                    .clamp(0.0, 1.0);
                if t >= 1.0 {
                    self.alpha = 1.0;
                    self.phase = Phase::Idle;
                    self.ticker_registered = false;
                    TickOutcome::FinishFadeIn
                } else {
                    TickOutcome::Apply {
                        alpha_byte: alpha_to_byte(self.alpha),
                        deadline: self.start_at + self.duration,
                    }
                }
            }
            Phase::Idle | Phase::Minimized | Phase::PendingRestore => {
                self.ticker_registered = false;
                TickOutcome::Stop
            }
        }
    }
}

/// Cubic ease-out curve `1 - (1 - t)^3`.
pub(crate) fn ease_out_cubic(t: f64) -> f64 {
    let inv = 1.0 - t.clamp(0.0, 1.0);
    1.0 - inv * inv * inv
}

/// Converts normalized opacity `[0.0, 1.0]` into a Win32 `LWA_ALPHA` byte.
pub(crate) fn alpha_to_byte(alpha: f64) -> u8 {
    (alpha.clamp(0.0, 1.0) * 255.0).round() as u8
}

/// Returns whether the fade state currently owns `WS_EX_LAYERED` on `hwnd`, so
/// `shell::restyle` preserves the bit while animating or minimized.
pub(crate) fn owns_layered(hwnd: HWND) -> bool {
    crate::window::fade_state(hwnd).is_some_and(|s| s.owns_layered)
}

/// Whether `hwnd` should play smooth minimize/restore fade animations.
fn can_fade(surface: &Surface, hwnd: HWND) -> bool {
    if crate::window::in_background() || surface.environment.get().reduce_motion {
        return false;
    }
    crate::window_state::top_level(hwnd)
}

/// Toggles `DWMWA_TRANSITIONS_FORCEDISABLED` on `hwnd`.
pub(crate) fn set_dwm_transitions_disabled(hwnd: HWND, disabled: bool) {
    let value: i32 = i32::from(disabled);
    // SAFETY: `value` is a BOOL-sized i32 matching DWMWA_TRANSITIONS_FORCEDISABLED.
    let _ = unsafe {
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_TRANSITIONS_FORCEDISABLED,
            &value as *const i32 as *const _,
            std::mem::size_of::<i32>() as u32,
        )
    };
}

/// Ensures `WS_EX_LAYERED` is present on `hwnd` and sets its alpha atomically.
/// Returns `false` if `SetLayeredWindowAttributes` fails (reverting any style
/// bit we added so callers can fall back cleanly).
pub(crate) fn apply_layered_alpha(hwnd: HWND, state: &mut FadeState, alpha_byte: u8) -> bool {
    // SAFETY: plain style and layered-attribute calls on a live UI-thread window.
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        let added = ex & WS_EX_LAYERED.0 == 0;
        if added {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, (ex | WS_EX_LAYERED.0) as isize);
            state.owns_layered = true;
        }
        if SetLayeredWindowAttributes(hwnd, COLORREF(0), alpha_byte, LWA_ALPHA).is_ok() {
            return true;
        }
        if added {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex as isize);
            state.owns_layered = false;
        }
    }
    false
}

/// Restores `hwnd` to full opacity, removes `WS_EX_LAYERED` if owned by us (and
/// not needed by `click_through` / `box_none`), and re-enables DWM transitions.
pub(crate) fn cleanup_to_idle(hwnd: HWND, state: &mut FadeState, touch_hwnd: bool) {
    if touch_hwnd && unsafe { IsWindow(Some(hwnd)).as_bool() } {
        // SAFETY: plain queries/updates on a live UI-thread window.
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
            if ex & WS_EX_LAYERED.0 != 0 {
                let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA);
            }
            if state.owns_layered {
                let keep_layered = crate::window::shell(hwnd).is_some_and(|s| {
                    let attrs = s.attrs();
                    attrs.click_through || attrs.box_none
                });
                if !keep_layered && ex & WS_EX_LAYERED.0 != 0 {
                    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, (ex & !WS_EX_LAYERED.0) as isize);
                }
            }
        }
        if state.transitions_disabled {
            set_dwm_transitions_disabled(hwnd, false);
        }
    }
    state.owns_layered = false;
    state.transitions_disabled = false;
    state.alpha = 1.0;
    state.from_alpha = 1.0;
    state.to_alpha = 1.0;
    state.phase = Phase::Idle;
    state.ticker_registered = false;
    state.committing_minimize = false;
}

/// Commits the real Win32 minimize after fade-out reaches alpha 0.
fn commit_minimize_now(hwnd: HWND, mut state: FadeState) {
    // SAFETY: plain queries/calls on a live UI-thread window.
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() || IsIconic(hwnd).as_bool() {
            crate::window::set_fade_state(hwnd, state);
            return;
        }
        if !state.transitions_disabled {
            set_dwm_transitions_disabled(hwnd, true);
            state.transitions_disabled = true;
        }
        let _ = apply_layered_alpha(hwnd, &mut state, 0);
        state.alpha = 0.0;
        state.phase = Phase::Minimized;
        state.ticker_registered = false;
        state.committing_minimize = true;
        crate::window::set_fade_state(hwnd, state);

        // Preserve foreground if the user already focused another app during the
        // 140 ms fade-out; otherwise use SW_MINIMIZE so Windows activates the
        // next z-order window cleanly.
        let cmd = if GetForegroundWindow() == hwnd {
            SW_MINIMIZE
        } else {
            SW_SHOWMINNOACTIVE
        };
        let _ = ShowWindow(hwnd, cmd);
    }
    if let Some(mut after) = crate::window::fade_state(hwnd) {
        after.committing_minimize = false;
        // If ShowWindow somehow failed to minimize (e.g. blocked), never leave
        // the window invisible.
        // SAFETY: plain window state queries.
        let still_visible_unminimized = unsafe {
            IsWindow(Some(hwnd)).as_bool()
                && IsWindowVisible(hwnd).as_bool()
                && !IsIconic(hwnd).as_bool()
        };
        if still_visible_unminimized && after.phase == Phase::Minimized {
            cleanup_to_idle(hwnd, &mut after, true);
        }
        crate::window::set_fade_state(hwnd, after);
    }
}

/// Registers the single vblank-paced frame client for `hwnd` if not already active.
fn ensure_ticker(surface: &Rc<Surface>, hwnd: HWND, state: &mut FadeState) {
    if state.ticker_registered {
        surface.ensure_ticking();
        return;
    }
    state.ticker_registered = true;
    let deadline = state.start_at + state.duration;
    let raw_hwnd = hwnd.0 as isize;
    surface.on_frame_at(Some(deadline), move |_surface, now| {
        let hwnd = HWND(raw_hwnd as *mut _);
        // SAFETY: plain validity query.
        if !unsafe { IsWindow(Some(hwnd)).as_bool() } {
            return Next::Done;
        }
        let Some(mut st) = crate::window::fade_state(hwnd) else {
            return Next::Done;
        };
        match st.step(now) {
            TickOutcome::Stop => {
                crate::window::set_fade_state(hwnd, st);
                Next::Done
            }
            TickOutcome::Apply {
                alpha_byte,
                deadline,
            } => {
                if !apply_layered_alpha(hwnd, &mut st, alpha_byte) {
                    cleanup_to_idle(hwnd, &mut st, true);
                    crate::window::set_fade_state(hwnd, st);
                    return Next::Done;
                }
                crate::window::set_fade_state(hwnd, st);
                Next::At(deadline)
            }
            TickOutcome::CommitMinimize => {
                commit_minimize_now(hwnd, st);
                Next::Done
            }
            TickOutcome::FinishFadeIn => {
                cleanup_to_idle(hwnd, &mut st, true);
                crate::window::set_fade_state(hwnd, st);
                Next::Done
            }
        }
    });
}

/// Unified entry point for explicit minimize requests (title-bar `-` button,
/// `MenuRole::Minimize`, `WindowRequest::Minimize`).
pub(crate) fn request_minimize(hwnd: HWND) {
    let Some(surface) = crate::window::surface_of(hwnd) else {
        // SAFETY: plain fallback call.
        let _ = unsafe { ShowWindow(hwnd, SW_MINIMIZE) };
        return;
    };
    if !start_minimize_fade(&surface, hwnd) {
        // SAFETY: plain fallback call when fade is skipped or unavailable.
        let _ = unsafe { ShowWindow(hwnd, SW_MINIMIZE) };
    }
}

/// Handles `WM_SYSCOMMAND(SC_MINIMIZE)`. Returns `true` when intercepted (fade
/// started or already running) so the caller consumes the message.
pub(crate) fn on_syscommand_minimize(surface: &Rc<Surface>, hwnd: HWND) -> bool {
    start_minimize_fade(surface, hwnd)
}

/// Starts a fade-out minimize if eligible. Returns `true` if the fade is now
/// driving the minimize (caller must NOT invoke `ShowWindow(SW_MINIMIZE)`).
fn start_minimize_fade(surface: &Rc<Surface>, hwnd: HWND) -> bool {
    if !can_fade(surface, hwnd) {
        return false;
    }
    // SAFETY: plain window state queries.
    let (visible, iconic) = unsafe {
        (
            IsWindowVisible(hwnd).as_bool(),
            IsIconic(hwnd).as_bool(),
        )
    };
    if !visible || iconic {
        return false;
    }
    let Some(mut state) = crate::window::fade_state(hwnd) else {
        return false;
    };
    if state.committing_minimize {
        return false;
    }
    if state.phase == Phase::FadingOut {
        // Already fading out: ignore duplicate minimize triggers instead of
        // restarting from 1.0.
        return true;
    }
    // Close any floating popups owned by this window before fading out.
    crate::popup::press_beyond(surface, hwnd);

    let now = surface.clock();
    if !state.begin_fade_out(now) {
        return true;
    }
    if !state.transitions_disabled {
        set_dwm_transitions_disabled(hwnd, true);
        state.transitions_disabled = true;
    }
    let start_byte = alpha_to_byte(state.alpha);
    if !apply_layered_alpha(hwnd, &mut state, start_byte) {
        cleanup_to_idle(hwnd, &mut state, true);
        crate::window::set_fade_state(hwnd, state);
        return false;
    }
    if state.duration <= 0.0 {
        commit_minimize_now(hwnd, state);
        return true;
    }
    ensure_ticker(surface, hwnd, &mut state);
    crate::window::set_fade_state(hwnd, state);
    true
}

/// Prepares a minimized window to restore at alpha 0 with DWM transitions off.
pub(crate) fn prepare_restore(surface: &Rc<Surface>, hwnd: HWND) {
    if !can_fade(surface, hwnd) {
        return;
    }
    let Some(mut state) = crate::window::fade_state(hwnd) else {
        return;
    };
    if matches!(state.phase, Phase::PendingRestore | Phase::FadingIn) {
        return;
    }
    if !state.transitions_disabled {
        set_dwm_transitions_disabled(hwnd, true);
        state.transitions_disabled = true;
    }
    if !apply_layered_alpha(hwnd, &mut state, 0) {
        cleanup_to_idle(hwnd, &mut state, true);
        crate::window::set_fade_state(hwnd, state);
        return;
    }
    state.alpha = 0.0;
    state.phase = Phase::PendingRestore;
    crate::window::set_fade_state(hwnd, state);
}

/// Handles `WM_SYSCOMMAND(SC_RESTORE)`. Returns `true` if consumed (only when
/// reversing an active `FadingOut` back into `FadingIn`).
pub(crate) fn on_syscommand_restore(surface: &Rc<Surface>, hwnd: HWND) -> bool {
    // SAFETY: plain iconic query.
    if unsafe { IsIconic(hwnd).as_bool() } {
        prepare_restore(surface, hwnd);
        return false;
    }
    cancel_fade_out_to_fade_in(surface, hwnd)
}

/// Handles `WM_SYSCOMMAND(SC_MAXIMIZE)` while a fade-out is in flight: cancels
/// the pending minimize and fades back in before default maximize runs.
pub(crate) fn on_syscommand_maximize(surface: &Rc<Surface>, hwnd: HWND) {
    let _ = cancel_fade_out_to_fade_in(surface, hwnd);
}

/// Handles `WindowRequest::Restore` / `WindowRequest::Focus`: prepares alpha 0
/// before `ShowWindow(SW_RESTORE)` when iconic, or reverses an active fade-out.
pub(crate) fn on_request_restore_or_focus(hwnd: HWND) {
    let Some(surface) = crate::window::surface_of(hwnd) else {
        return;
    };
    // SAFETY: plain iconic query.
    if unsafe { IsIconic(hwnd).as_bool() } {
        prepare_restore(&surface, hwnd);
        // SAFETY: plain restore call.
        let _ = unsafe { ShowWindow(hwnd, SW_RESTORE) };
    } else {
        let _ = cancel_fade_out_to_fade_in(&surface, hwnd);
    }
}

/// Catches restore paths that bypass `WM_SYSCOMMAND` (such as
/// `SwitchToThisWindow`, `ShowWindowAsync`, Alt+Tab, Win+D) right before
/// win32k un-minimizes the window.
pub(crate) fn on_window_pos_changing(surface: &Rc<Surface>, hwnd: HWND, pos: &WINDOWPOS) {
    if !can_fade(surface, hwnd) || pos.flags.contains(SWP_HIDEWINDOW) {
        return;
    }
    // SAFETY: plain iconic query; WS_MINIMIZE is still set during WM_WINDOWPOSCHANGING.
    if !unsafe { IsIconic(hwnd).as_bool() } {
        return;
    }
    let moving_onscreen = !pos.flags.contains(SWP_NOMOVE) && pos.x > -16_000 && pos.y > -16_000;
    let showing_sized =
        pos.flags.contains(SWP_SHOWWINDOW) && (!pos.flags.contains(SWP_NOSIZE) && pos.cx > 0 && pos.cy > 0);
    if moving_onscreen || showing_sized {
        prepare_restore(surface, hwnd);
    }
}

/// Called from `WM_SIZE(SIZE_MINIMIZED)` so externally minimized windows also
/// disable DWM transitions before their next restore.
pub(crate) fn on_minimized(surface: &Rc<Surface>, hwnd: HWND) {
    let Some(mut state) = crate::window::fade_state(hwnd) else {
        return;
    };
    if !can_fade(surface, hwnd) {
        if state.owns_layered || state.transitions_disabled || state.phase != Phase::Idle {
            cleanup_to_idle(hwnd, &mut state, true);
            crate::window::set_fade_state(hwnd, state);
        }
        return;
    }
    if !state.transitions_disabled {
        set_dwm_transitions_disabled(hwnd, true);
        state.transitions_disabled = true;
    }
    state.phase = Phase::Minimized;
    state.alpha = 0.0;
    state.ticker_registered = false;
    crate::window::set_fade_state(hwnd, state);
}

/// Called from `WM_SIZE` (non-minimized, paintable) right AFTER the fresh frame
/// has been painted and presented onto the swap chain.
pub(crate) fn on_restored_painted(surface: &Rc<Surface>, hwnd: HWND) {
    let Some(mut state) = crate::window::fade_state(hwnd) else {
        return;
    };
    if !matches!(state.phase, Phase::Minimized | Phase::PendingRestore) {
        return;
    }
    if !can_fade(surface, hwnd) {
        cleanup_to_idle(hwnd, &mut state, true);
        crate::window::set_fade_state(hwnd, state);
        return;
    }
    if !state.transitions_disabled {
        set_dwm_transitions_disabled(hwnd, true);
        state.transitions_disabled = true;
    }
    if !apply_layered_alpha(hwnd, &mut state, 0) {
        cleanup_to_idle(hwnd, &mut state, true);
        crate::window::set_fade_state(hwnd, state);
        return;
    }
    let now = surface.clock();
    if state.begin_fade_in(now) {
        ensure_ticker(surface, hwnd, &mut state);
    }
    crate::window::set_fade_state(hwnd, state);
}

/// Called on `WM_ACTIVATE` when the window becomes active:
/// - If fading out (e.g. rapid 2nd taskbar click or Alt+Tab back), smoothly
///   reverses into fade-in.
/// - Failsafe: if somehow visible and non-iconic while still in `Minimized` /
///   `PendingRestore`, starts fade-in so the window can never remain invisible.
pub(crate) fn on_activated(surface: &Rc<Surface>, hwnd: HWND) {
    if cancel_fade_out_to_fade_in(surface, hwnd) {
        return;
    }
    // SAFETY: plain visibility/iconic queries.
    let visible_unminimized =
        unsafe { IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() };
    if visible_unminimized {
        on_restored_painted(surface, hwnd);
    }
}

/// Called when the user clicks inside a window that is currently fading out:
/// immediately reverses into fade-in.
pub(crate) fn on_user_interaction(surface: &Rc<Surface>, hwnd: HWND) {
    let _ = cancel_fade_out_to_fade_in(surface, hwnd);
}

/// Reverses an active `FadingOut` smoothly into `FadingIn`. Returns `true` if a
/// fade-out was active and reversed.
fn cancel_fade_out_to_fade_in(surface: &Rc<Surface>, hwnd: HWND) -> bool {
    let Some(mut state) = crate::window::fade_state(hwnd) else {
        return false;
    };
    if state.phase != Phase::FadingOut {
        return false;
    }
    if !can_fade(surface, hwnd) {
        cleanup_to_idle(hwnd, &mut state, true);
        crate::window::set_fade_state(hwnd, state);
        return true;
    }
    let now = surface.clock();
    if state.begin_fade_in(now) {
        let start_byte = alpha_to_byte(state.alpha);
        if !apply_layered_alpha(hwnd, &mut state, start_byte) {
            cleanup_to_idle(hwnd, &mut state, true);
        } else if state.duration <= 0.0 {
            cleanup_to_idle(hwnd, &mut state, true);
        } else {
            ensure_ticker(surface, hwnd, &mut state);
        }
    }
    crate::window::set_fade_state(hwnd, state);
    true
}

/// Resets fade state when a window is explicitly hidden, shown from hidden, or
/// destroyed so no stale alpha or DWM attribute lingers.
pub(crate) fn reset(hwnd: HWND, touch_hwnd: bool) {
    let Some(mut state) = crate::window::fade_state(hwnd) else {
        return;
    };
    if state.phase == Phase::Idle && !state.owns_layered && !state.transitions_disabled {
        return;
    }
    cleanup_to_idle(hwnd, &mut state, touch_hwnd);
    crate::window::set_fade_state(hwnd, state);
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::UI::WindowsAndMessaging::{
        DestroyWindow, GetLayeredWindowAttributes, LAYERED_WINDOW_ATTRIBUTES_FLAGS,
        WS_EX_NOREDIRECTIONBITMAP,
    };

    #[test]
    fn ease_out_cubic_endpoints_and_monotonicity() {
        assert_eq!(ease_out_cubic(0.0), 0.0);
        assert_eq!(ease_out_cubic(1.0), 1.0);
        assert!(ease_out_cubic(0.5) > 0.8, "ease-out accelerates early");
        let mut prev = 0.0;
        for i in 1..=20 {
            let v = ease_out_cubic(i as f64 / 20.0);
            assert!(v >= prev, "monotonic at step {i}");
            prev = v;
        }
    }

    #[test]
    fn fade_out_and_fade_in_lifecycle() {
        let mut st = FadeState::new();
        assert_eq!(st.phase, Phase::Idle);

        // Begin fade-out at t=1.0
        assert!(st.begin_fade_out(1.0));
        assert_eq!(st.phase, Phase::FadingOut);
        assert!((st.duration - FADE_OUT_SECS).abs() < 1e-9);

        // Duplicate minimize during fade-out is ignored.
        assert!(!st.begin_fade_out(1.02));

        // Midpoint step
        let mid = st.step(1.0 + FADE_OUT_SECS * 0.5);
        match mid {
            TickOutcome::Apply { alpha_byte, .. } => {
                assert!(alpha_byte > 0 && alpha_byte < 128, "ease-out past halfway: {alpha_byte}");
            }
            other => panic!("expected Apply at midpoint, got {other:?}"),
        }

        // Completion commits minimize
        assert_eq!(st.step(1.0 + FADE_OUT_SECS), TickOutcome::CommitMinimize);
        assert_eq!(st.phase, Phase::Minimized);
        assert_eq!(st.alpha, 0.0);

        // Restore -> FadeIn
        assert!(st.begin_fade_in(2.0));
        assert_eq!(st.phase, Phase::FadingIn);
        assert!((st.duration - FADE_IN_SECS).abs() < 1e-9);

        let mid_in = st.step(2.0 + FADE_IN_SECS * 0.5);
        match mid_in {
            TickOutcome::Apply { alpha_byte, .. } => {
                assert!(alpha_byte > 180 && alpha_byte < 255, "ease-out fade-in: {alpha_byte}");
            }
            other => panic!("expected Apply during fade-in, got {other:?}"),
        }

        // Completion finishes cleanly to Idle
        assert_eq!(st.step(2.0 + FADE_IN_SECS), TickOutcome::FinishFadeIn);
        assert_eq!(st.phase, Phase::Idle);
        assert_eq!(st.alpha, 1.0);
    }

    #[test]
    fn rapid_reversal_during_fade_out_and_fade_in_never_sticks_transparent() {
        let mut st = FadeState::new();
        assert!(st.begin_fade_out(10.0));
        let mid_t = 10.0 + FADE_OUT_SECS * 0.35;
        let expected_alpha = st.sample_at(mid_t);
        assert!(expected_alpha > 0.0 && expected_alpha < 1.0);

        // User rapidly clicks taskbar icon / activates mid-fade-out -> reverse to fade-in
        assert!(st.begin_fade_in(mid_t));
        assert_eq!(st.phase, Phase::FadingIn);
        assert!((st.from_alpha - expected_alpha).abs() < 1e-9);
        assert!(st.duration >= MIN_REVERSAL_SECS && st.duration <= FADE_IN_SECS);

        // User immediately minimizes again mid-fade-in -> reverse back to fade-out
        let mid_in_t = mid_t + st.duration * 0.4;
        let rev_alpha = st.sample_at(mid_in_t);
        assert!(rev_alpha > expected_alpha && rev_alpha < 1.0);
        assert!(st.begin_fade_out(mid_in_t));
        assert_eq!(st.phase, Phase::FadingOut);
        assert!((st.from_alpha - rev_alpha).abs() < 1e-9);

        // Finishes cleanly at CommitMinimize
        let end_t = mid_in_t + st.duration + 0.001;
        assert_eq!(st.step(end_t), TickOutcome::CommitMinimize);
        assert_eq!(st.phase, Phase::Minimized);

        // Restore finishes cleanly at alpha=1.0, Idle
        assert!(st.begin_fade_in(end_t + 0.1));
        assert_eq!(
            st.step(end_t + 0.1 + FADE_IN_SECS + 0.001),
            TickOutcome::FinishFadeIn
        );
        assert_eq!(st.phase, Phase::Idle);
        assert_eq!(st.alpha, 1.0);
    }

    #[test]
    fn headless_layered_and_dwm_transition_roundtrip_on_normal_and_composed_windows() {
        // Silent headless test: windows are NEVER shown (WS_VISIBLE == 0).
        for transparent in [false, true] {
            let surface = Surface::new(Default::default());
            let hwnd = crate::window::create(
                &surface,
                "NSH fade headless test",
                (320, 200),
                None,
                transparent,
            )
            .unwrap();
            let orig_ex = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32;
            if transparent {
                assert_ne!(orig_ex & WS_EX_NOREDIRECTIONBITMAP.0, 0);
            } else {
                assert_eq!(orig_ex & WS_EX_LAYERED.0, 0);
            }

            let mut st = FadeState::new();
            set_dwm_transitions_disabled(hwnd, true);
            st.transitions_disabled = true;

            assert!(apply_layered_alpha(hwnd, &mut st, 128));
            assert!(st.owns_layered);
            crate::window::set_fade_state(hwnd, st);
            assert!(owns_layered(hwnd));

            let mut alpha = 0u8;
            let mut flags = LAYERED_WINDOW_ATTRIBUTES_FLAGS(0);
            unsafe {
                GetLayeredWindowAttributes(hwnd, None, Some(&mut alpha), Some(&mut flags))
                    .expect("layered alpha readable");
            }
            assert_eq!(alpha, 128);
            assert_eq!(flags, LWA_ALPHA);

            // Re-styling the window while fading preserves WS_EX_LAYERED.
            let mut attrs = nsh_core::desktop::WindowAttributes::default();
            attrs.resizable = Some(false);
            crate::shell::apply(&surface, hwnd, &attrs);
            let during_ex = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32;
            assert_ne!(
                during_ex & WS_EX_LAYERED.0,
                0,
                "shell::restyle must preserve fade-owned WS_EX_LAYERED"
            );

            // Cleanup restores original non-layered style and DWM transitions.
            let mut st = crate::window::fade_state(hwnd).unwrap();
            cleanup_to_idle(hwnd, &mut st, true);
            crate::window::set_fade_state(hwnd, st);
            let restored_ex = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32;
            assert_eq!(
                restored_ex & WS_EX_LAYERED.0,
                0,
                "WS_EX_LAYERED removed when returning to Idle"
            );
            assert!(!owns_layered(hwnd));

            unsafe { DestroyWindow(hwnd).unwrap() };
        }
    }

    #[test]
    fn headless_preexisting_layered_window_preserves_layered_style_on_cleanup() {
        let surface = Surface::new(Default::default());
        let hwnd = crate::window::create(
            &surface,
            "NSH fade preexisting layered",
            (240, 160),
            None,
            false,
        )
        .unwrap();
        let mut attrs = nsh_core::desktop::WindowAttributes::default();
        attrs.pointer_events = Some(nsh_core::desktop::WindowPointerEvents::None);
        crate::shell::apply(&surface, hwnd, &attrs);
        let before_ex = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32;
        assert_ne!(before_ex & WS_EX_LAYERED.0, 0);

        let mut st = FadeState::new();
        assert!(apply_layered_alpha(hwnd, &mut st, 64));
        assert!(
            !st.owns_layered,
            "must not claim ownership of pre-existing WS_EX_LAYERED"
        );
        cleanup_to_idle(hwnd, &mut st, true);

        let after_ex = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32;
        assert_ne!(
            after_ex & WS_EX_LAYERED.0,
            0,
            "pre-existing WS_EX_LAYERED must remain set"
        );
        let mut alpha = 0u8;
        let mut flags = LAYERED_WINDOW_ATTRIBUTES_FLAGS(0);
        unsafe {
            GetLayeredWindowAttributes(hwnd, None, Some(&mut alpha), Some(&mut flags))
                .expect("layered alpha readable");
            DestroyWindow(hwnd).unwrap();
        }
        assert_eq!(alpha, 255, "alpha restored to opaque 255");
    }

    #[test]
    fn non_iconic_syscommand_restore_does_not_fade_unmaximize() {
        let surface = Surface::new(Default::default());
        let hwnd = crate::window::create(
            &surface,
            "NSH fade unmaximize guard",
            (240, 160),
            None,
            false,
        )
        .unwrap();
        assert!(!on_syscommand_restore(&surface, hwnd));
        let st = crate::window::fade_state(hwnd).unwrap();
        assert_eq!(st.phase, Phase::Idle);
        assert!(!st.owns_layered);
        let ex = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32;
        assert_eq!(ex & WS_EX_LAYERED.0, 0);
        unsafe { DestroyWindow(hwnd).unwrap() };
    }
}
