import { describe, expect, it } from 'vitest';
import type { DeckWorkspaceState } from '@mention/shared-types/deck';
import { colorPalette, PALETTE_ENGINE } from '@oxy.so/bloom-language/paint-engine';
import { liftPanelPalettes, withPanelPalettes } from '../../services/communities/deck/deckPalettes';

const panel = (colorPreset?: string): DeckWorkspaceState['panels'][string] => ({
  source: 'explore',
  width: 400,
  resizable: true,
  appearance: 'solid',
  ...(colorPreset ? { colorPreset } : {}),
});
const workspace = (panels: DeckWorkspaceState['panels']): DeckWorkspaceState => ({
  syncEnabled: true,
  panels,
  order: Object.keys(panels),
});

describe('Deck column palettes', () => {
  it('solves each coloured column once, when the workspace is saved, with the engine the app draws with', () => {
    const saved = withPanelPalettes(workspace({ a: panel('plum'), b: panel() }));
    expect(saved.panels.a?.colorPalette).toEqual(colorPalette('plum'));
    expect(saved.panels.b).not.toHaveProperty('colorPalette');
    // Saved again: the kept palette stays; a changed colour is solved again.
    expect(withPanelPalettes(saved).panels.a?.colorPalette).toBe(saved.panels.a?.colorPalette);
    const recoloured = withPanelPalettes({
      ...saved,
      panels: { ...saved.panels, a: { ...saved.panels.a!, colorPreset: 'navy' } },
    });
    expect(recoloured.panels.a?.colorPalette).toMatchObject({
      engine: PALETTE_ENGINE,
      recipe: { preset: 'navy' },
    });
  });

  it('sends the palettes apart from the workspace, one per colour, and solves a column saved before them', () => {
    const lifted = liftPanelPalettes(
      workspace({ a: panel('plum'), b: panel('plum'), c: panel('mint'), d: panel() }),
    );
    expect(
      lifted.palettes.map((p) => (p as { recipe: { preset: string } }).recipe.preset).sort(),
    ).toEqual(['mint', 'plum']);
    for (const column of Object.values(lifted.state!.panels))
      expect(column).not.toHaveProperty('colorPalette');
    expect(liftPanelPalettes(null)).toEqual({ state: null, palettes: [] });
  });
});
