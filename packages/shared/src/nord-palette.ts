export const NORD_PROJECT_PALETTE = [
  "#88C0D0", // Nord8  Frost Pure Cyan
  "#A3BE8C", // Nord14 Aurora Sage Green
  "#B48EAD", // Nord15 Aurora Muted Purple
  "#81A1C1", // Nord9  Frost Arctic Blue
  "#EBCB8B", // Nord13 Aurora Soft Amber
  "#8FBCBB", // Nord7  Frost Polar Teal
  "#D08770", // Nord12 Aurora Warm Terracotta
  "#5E81AC", // Nord10 Frost Deep Fjord
] as const;

export type NordProjectColor = (typeof NORD_PROJECT_PALETTE)[number];

/**
 * Pick an unused Nord soft palette color first; if all 8 are in use, cycle by active project count.
 */
export function allocateNordProjectColor(usedColors: readonly string[]): NordProjectColor {
  const used = new Set(usedColors.map((c) => c.toUpperCase()));
  for (const candidate of NORD_PROJECT_PALETTE) {
    if (!used.has(candidate.toUpperCase())) {
      return candidate;
    }
  }
  return NORD_PROJECT_PALETTE[usedColors.length % NORD_PROJECT_PALETTE.length]!;
}
