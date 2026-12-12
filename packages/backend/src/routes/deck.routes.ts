import { DECK_LIMITS, type DeckWorkspaceState } from '@mention/shared-types/deck';
import { USER_PROFILE_COLORS } from '@oxy.so/contracts';
import { getRequiredOxyUserId, type OxyAuthRequest } from '@oxy.so/core/server';
import { Router } from 'express';
import { liftPanelPalettes, withPanelPalettes } from '../services/communities/deck/deckPalettes';
import {
  loadDeckWorkspace,
  saveDeckWorkspace,
} from '../services/communities/deck/deckWorkspaceService';
import { deckWorkspaceUpdateSchema } from '../services/communities/deck/deckWorkspaceValidation';

const premiumColors = new Set<string>(
  USER_PROFILE_COLORS.filter(({ gate }) => gate === 'premium').map(({ name }) => name),
);

function removePremiumPresets<T extends DeckWorkspaceState | null>(state: T): T {
  if (!state) return state;
  const premiumPanels = Object.entries(state.panels).filter(([, panel]) =>
    premiumColors.has(panel.colorPreset ?? ''),
  );
  if (premiumPanels.length === 0) return state;
  const panels = { ...state.panels };
  for (const [id, { colorPreset: _premiumColor, ...panel }] of premiumPanels) panels[id] = panel;
  return { ...state, panels };
}

/** Mounted exclusively under authenticatedApi: the session owns this private document. */
const router = Router();
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
});
router.get('/', async (req: OxyAuthRequest, res) => {
  const workspace = await loadDeckWorkspace(getRequiredOxyUserId(req));
  res.json({ ...workspace, ...liftPanelPalettes(removePremiumPresets(workspace.state)) });
});
router.put('/', async (req: OxyAuthRequest, res) => {
  if (Buffer.byteLength(JSON.stringify(req.body) ?? '', 'utf8') > DECK_LIMITS.payloadBytes) {
    res.status(413).json({ error: 'Deck workspace is too large' });
    return;
  }
  const parsed = deckWorkspaceUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid Deck workspace', issues: parsed.error.issues });
    return;
  }
  // Each column's colour is solved here, once, and kept with it (`deckPalettes.ts`).
  const state = withPanelPalettes(removePremiumPresets(parsed.data.state));
  const { saved, workspace } = await saveDeckWorkspace(getRequiredOxyUserId(req), {
    ...parsed.data,
    state,
  });
  res.status(saved ? 200 : 409).json({
    ...workspace,
    ...liftPanelPalettes(saved ? workspace.state : removePremiumPresets(workspace.state)),
  });
});
export default router;
