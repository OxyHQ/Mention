/**
 * A feed's recommendation card, as the feed rows import it. Native (and Jest)
 * take the card module directly: Metro inlines `import()` on native, so a lazy
 * boundary would save nothing there. The web half (`./FeedInterstitialSlot.web`)
 * loads it on demand.
 */
export { default } from './FeedInterstitial';
