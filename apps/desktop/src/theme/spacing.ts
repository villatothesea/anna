/**
 * Global 4px Spacing Scale & Gestalt Proximity Layout Tokens.
 *
 * Every spacing value is a strict multiple of 4px (`0 / 4 / 8 / 12 / 16 / 20 / 24`).
 * Semantic tokens follow Gestalt proximity ("inner < outer"):
 *   - Tight intra-item pairs (icon <-> label, title <-> subtitle, sub-agent rows): 4px
 *   - Peer items inside the same group (cards in a section, toolbar clusters): 8px
 *   - Container insets & inter-section breathing room (sidebar gutter, card padding, section gaps): 12px
 *   - Primary shell & scroll gutters (topbar horizontal padding, right-pane scroll padding): 16px
 */
export const SPACE = {
  0: 0,
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
} as const;

export type SpaceStep = keyof typeof SPACE;

export const LAYOUT_SPACE = {
  /** Tightest intra-item gap: icon <-> text, wordmark <-> subtitle, stacked sub-agent rows (4px). */
  inlineTight: SPACE[1],
  /** Related peer items inside a card or control cluster (8px). */
  inlineGroup: SPACE[2],
  /** Vertical gap between stacked rows inside a card body (4px). */
  itemStack: SPACE[1],
  /** Vertical gap between sibling cards in the same section (8px). */
  cardStack: SPACE[2],
  /** Vertical gap between distinct sections or groups (12px). */
  sectionStack: SPACE[3],
  /** Standard card internal padding (horizontal 12px, vertical 8px). */
  cardPadX: SPACE[3],
  cardPadY: SPACE[2],
  /** Elevated hero card (ANNA master card) internal padding (left 16px, right 12px, vertical 8px). */
  heroCardPadLeft: SPACE[4],
  heroCardPadRight: SPACE[3],
  heroCardPadY: SPACE[2],
  /** Outer horizontal/vertical inset for LeftSidebar cards & bottom quota card (12px). */
  sidebarInset: SPACE[3],
  /** Compact vertical separation between stacked sidebar chrome blocks (8px). */
  sidebarBlockGap: SPACE[2],
  /** TopBar horizontal padding & cluster spacing. */
  topbarPadX: SPACE[3],
  topbarClusterGap: SPACE[2],
  topbarActionGap: SPACE[1],
  /** Floating RightPane outer breathing margins (4px grid; unclipped subtle drop shadow on all 4 sides). */
  floatingPaneInsetTop: SPACE[2],
  floatingPaneInsetLeft: SPACE[2],
  floatingPaneInsetRight: SPACE[2],
  floatingPaneInsetBottom: SPACE[3],
  /** Floating RightPane header & scroll body padding. */
  paneHeaderPadX: SPACE[3],
  paneScrollPad: SPACE[4],
  paneSectionGap: SPACE[3],
} as const;

/** 4px-aligned structural shell metrics (heights & hit-target dimensions). */
export const SHELL_METRICS = {
  topbarHeight: 44,
  /** Native macOS traffic lights (12px tall) sit centered in the 44px top bar (y=16..28),
   *  leaving strictly equal 16px clearance above (y=0..16) and below (y=28..44) to the ANNA card. */
  macTrafficLightTopInset: 16,
  macTrafficLightHeight: 12,
  macTrafficLightSafeHeight: 44,
  /** Horizontal safe inset clearing the 3 native macOS traffic lights (x=16..70) inside LeftSidebar. */
  macTrafficLightLeftInset: 76,
  annaCardMinHeight: 60,
  quotaCardHeight: 36,
  pendingPillHeight: 32,
  rightPaneHeaderHeight: 40,
  iconButtonSize: 32,
  compactIconButtonSize: 28,
  microButtonSize: 24,
  sectionHeaderHeight: 24,
  groupHeaderHeight: 28,
} as const;
