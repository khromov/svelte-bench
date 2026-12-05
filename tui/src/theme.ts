import { defaultTheme, type StyleInput, type Theme } from "tui";

/**
 * Svelte's brand colors: Svelte orange leads, with neutral slate greys around it and Svelte's
 * blue for links. Text keeps the terminal's own foreground, so the app reads in light and dark
 * themes alike; only accents carry color.
 */
export const palette = {
  /** Svelte orange, the logo's color. */
  orange: "#ff3e00",
  /** A lighter orange, for orange text that has to stay legible on dark backgrounds. */
  ember: "#ff6b3d",
  /** A pale orange tint, for quiet highlights. */
  peach: "#ffb595",
  white: "#ffffff",
  grey: "#8e8e9c",
  slate: "#676778",
  faint: "#4a4a58",
  blue: "#4b9fe1",
  green: "#3fb96e",
  amber: "#f5a524",
  red: "#ff5a5f",
} as const;

export const s = {
  brand: { fg: palette.orange, bold: true },
  accent: { fg: palette.ember, bold: true },
  accentSoft: { fg: palette.ember },
  peach: { fg: palette.peach },
  text: {},
  bold: { bold: true },
  muted: { fg: palette.grey },
  faint: { fg: palette.slate },
  rule: { fg: palette.faint },
  key: { fg: palette.ember, bold: true },
  keycap: { fg: palette.peach },
  /** The row the keys are on. */
  focus: { fg: palette.white, bg: palette.orange, bold: true },
  focusMuted: { fg: palette.white, bg: palette.orange },
  badge: { fg: palette.white, bg: palette.orange, bold: true },
  success: { fg: palette.green, bold: true },
  warning: { fg: palette.amber, bold: true },
  danger: { fg: palette.red, bold: true },
  link: { fg: palette.blue, underline: true },
  track: { fg: palette.faint },
} satisfies Record<string, StyleInput>;

/** The theme tui's own components and prompts draw with. */
export const theme: Theme = {
  ...defaultTheme,
  primary: s.brand,
  success: s.success,
  destructive: s.danger,
  muted: s.muted,
  highlight: s.focus,
  selected: s.accent,
  code: s.peach,
  link: s.link,
  heading: s.brand,
  border: { fg: palette.orange },
  match: { fg: palette.orange, bold: true, underline: true },
};

/** Green from 70%, amber from 50%, red below. */
export function scoreStyle(score: number): StyleInput {
  return score >= 0.7 ? s.success : score >= 0.5 ? s.warning : s.danger;
}
