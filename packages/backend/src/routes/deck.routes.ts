import { DECK_LIMITS, type DeckWorkspaceState } from '@mention/shared-types/deck';
import { USER_PROFILE_COLORS } from '@oxy.so/contracts';
import { getRequiredOxyUserId, type OxyAuthRequest } from '@oxy.so/core/server';
import { Router } from 'express';
import {
  loadDeckWorkspace,
  saveDeckWorkspace,
} from '../services/communities/deck/deckWorkspaceService';
import { deckWorkspaceUpdateSchema } from '../services/communities/deck/deckWorkspaceValidation';
import {
  canUseMentionPlus,
  mentionPlusEnforced,
  readMentionPlusForRequest,
} from '../services/accounts/mentionPlusFeatures';

const premiumColors = new Set<string>(
  USER_PROFILE_COLORS.filter(({ gate }) => gate === 'premium').map(({ name }) => name),
);

async function applyThemeAccess<T extends DeckWorkspaceState | null>(
  req: OxyAuthRequest,
  state: T,
  forWrite = false,
): Promise<T> {
  if (!state || !mentionPlusEnforced()) return state;
  const premiumPanels = Object.entries(state.panels).filter(([, panel]) =>
    premiumColors.has(panel.colorPreset ?? ''),
  );
  if (premiumPanels.length === 0) return state;
  // A grant outage must never erase a subscriber's stored color selection.
  const canUse = forWrite ? await readMentionPlusForRequest(req) : await canUseMentionPlus(req);
  if (canUse) return state;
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
  res.json({ ...workspace, state: await applyThemeAccess(req, workspace.state) });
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
  const state = await applyThemeAccess(req, parsed.data.state, true);
  const { saved, workspace } = await saveDeckWorkspace(getRequiredOxyUserId(req), {
    ...parsed.data,
    state,
  });
  res.status(saved ? 200 : 409).json({
    ...workspace,
    state: saved ? workspace.state : await applyThemeAccess(req, workspace.state),
  });
});
export default router;
