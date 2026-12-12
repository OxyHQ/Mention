import type { DeckWorkspaceState } from '@mention/shared-types/deck';
import { colorPalette, PALETTE_ENGINE } from '@oxy.so/bloom-language/paint-engine';

/**
 * A Deck column's colour is solved ONCE, when the workspace is saved, by Bloom's own paint engine (`@oxy.so/bloom-language/paint-engine`),
 * and kept with the column (`colorPalette`); a response sends every column's palette apart (`palettes`), which the app gives to its Deck
 * (Bloom's `.colorPalette`), so a column is drawn in its colour on its first frame with no solving in the browser.
 */

type Palette = Record<string, unknown>;

/** The column's kept palette when it is of the running engine and for its colour; else none. */
function keptPalette(panel: DeckWorkspaceState['panels'][string]): Palette | undefined {
  const kept = panel.colorPalette as
    | { engine?: unknown; recipe?: { preset?: unknown } }
    | undefined;
  return kept?.engine === PALETTE_ENGINE && kept.recipe?.preset === panel.colorPreset
    ? (kept as Palette)
    : undefined;
}

/** The workspace with each coloured column's palette, solved for the columns whose colour has none kept yet. */
export function withPanelPalettes(state: DeckWorkspaceState): DeckWorkspaceState {
  const panels: DeckWorkspaceState['panels'] = {};
  for (const [id, panel] of Object.entries(state.panels)) {
    const { colorPalette: _kept, ...rest } = panel;
    const palette = panel.colorPreset
      ? (keptPalette(panel) ?? (colorPalette(panel.colorPreset) as unknown as Palette | undefined))
      : undefined;
    panels[id] = palette ? { ...rest, colorPalette: palette } : rest;
  }
  return { ...state, panels };
}

/** A response's workspace without the kept palettes, and the palettes apart (a column saved before them is solved here). */
export function liftPanelPalettes(state: DeckWorkspaceState | null): {
  state: DeckWorkspaceState | null;
  palettes: Palette[];
} {
  if (!state) return { state, palettes: [] };
  const solved = withPanelPalettes(state);
  const palettes = new Map<string, Palette>();
  const panels: DeckWorkspaceState['panels'] = {};
  for (const [id, { colorPalette: palette, ...panel }] of Object.entries(solved.panels)) {
    if (palette && panel.colorPreset) palettes.set(panel.colorPreset, palette);
    panels[id] = panel;
  }
  return { state: { ...state, panels }, palettes: [...palettes.values()] };
}
