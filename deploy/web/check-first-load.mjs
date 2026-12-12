// The first load's budget: what the page asks for before it draws, compressed (gzip -9, as the edge's brotli is a little smaller still),
// from the build's own lists (`.bloom/build-dom/preload.json`: the entry's chunks and each route's). The entry's static closure is every
// page's; each route adds its screen's chunks. The root layout and the screens keep what their first frame does not draw behind
// `import lazy` (the settings dialog, the root's sheets, Clips' and a video's rails, a topic's widgets, the highlight editor, a profile's
// Jobs and Shop…): a static import of one of them pulls its whole tree back into every first load, and this says so before release.
//
//   node deploy/web/check-first-load.mjs <dist> <preload.json>
//
// Measured 2026-12-11: the shell 583 → 462 KB, home 605 → 563, a post 588 → 537, a profile 639 → 599 (mention.org on a throttled 4G paints
// after the shell and the route's chunks arrive; every 100 KB is about half a second there). 2026-12-12, after #2765: home 577 → 559, a post
// 551 → 532, a profile 615 → 581 (`LAZY` below).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const BUDGET_KB = { shell: 490, home: 620, p: 620, profile: 620 };

// What no first load may hold, each moved behind `import lazy` once (#2765, and the room made after it): the module, and a string only it
// carries into the build (a catalog key it alone says, `Mention::<key>`), and the first loads it stays out of (every one unless named). A static import that brings one back fails here, by name, even
// while the budgets still hold. Each marker must also be somewhere in the build, so a renamed key cannot pass by being gone.
const LAZY = [
  [
    'components/Profile/ProfileMenu.bloom (the profile\'s "…" menu)',
    'Mention::profile.actions.openOnInstance',
  ],
  [
    "components/Profile/ProfileMediaPicker.bloom (the pinned song or show's picker)",
    'Mention::profile.media.podcast.empty',
  ],
  [
    "components/Profile/ProfileAbout.bloom (an account's about page)",
    'Mention::accountCategories.title',
  ],
  [
    'components/Profile/ConnectionsScreen.bloom (followers and following)',
    'Mention::connections.emptyFollowers',
  ],
  ["components/Post/PostMenu.bloom (a post's ⋯ menu)", 'Mention::communities.postActions.ban'],
  [
    'components/Post/PostLanguageSheet.bloom (Read this post in)',
    'Mention::post.language.translateTo',
  ],
  [
    "components/Post/PostArticleReader.bloom (an article's reader)",
    'Mention::post.articleSheet.loadError',
  ],
  [
    "components/Payments/BoostAction.bloom (a post's Boost and the payments API)",
    'Mention::promotion.boosted',
  ],
  [
    "components/MentionStories/StoryStickerSheets.bloom (the story ring's viewer)",
    'Mention::stories.addYours.none',
    ['profile'],
  ],
  [
    "state/SettingsAPI/FeedAPI.bloom (the feed settings' API)",
    'Mention::settings.feed.presets.diverse',
  ],
  // Allo's SDK (its inbox, its chats, its MLS engine) loads when Chat is pressed: a profile's Chat button reads Allo's answer from
  // MentionChatAcceptance.bloom alone.
  ['AlloSDK components/allo-inbox/AlloInbox.bloom (the chats)', 'AlloSDK::allo.inbox.newDevice'],
  // The job board's types: a post reads its job as `PostJob.bloom` (its location's country a string), never the job board's country list.
  [
    "shared-types Sources/MentionTypes/Job.bloom (the job board's CountryCode)",
    { code: '"AD","AE","AF","AG"' },
  ],
  // Bloom's and oxy's, loaded only where drawn: the Deck's views (Deck mode), the stories viewer and its stickers (a story opened;
  // the tray, a ring and the highlights draw only their tiles), and the QR encoder (a sign-in or link sheet showing a code).
  ["Bloom ui/Sources/Deck/DeckView.bloom (the Deck's views)", 'Reset panel settings'],
  ['Bloom ui/social/Sources/Stories/StoryViewer.bloom (the stories viewer)', 'stories.position'],
  [
    'Bloom ui/social/Sources/Stories/StoryStickers.bloom (the story stickers)',
    'stories.sticker.countdownEnded',
  ],
  ['Bloom stdlib/Bloom/QRCode.bloom (the QR encoder)', { code: '[0,7,10,15,20,26,18,20,24,30' }],
  // `$FAIR`'s price chart and "Get FAIR" load once its search header draws them (`import lazy`), with Bloom's PriceChart.
  [
    "components/FaircoinChart/FaircoinChart.bloom ($FAIR's price chart)",
    'Mention::faircoin.getFair',
  ],
  ['Bloom ui/Sources/ChartCards/PriceChart.bloom (the price chart)', 'chartCards.changePeriod'],
];

const [dist, lists] = process.argv.slice(2);
const preload = JSON.parse(fs.readFileSync(lists, 'utf8'));
const sizes = new Map();
const gzip = (file) => {
  if (!sizes.has(file))
    sizes.set(file, zlib.gzipSync(fs.readFileSync(path.join(dist, file)), { level: 9 }).length);
  return sizes.get(file);
};
const closure = (starts) => {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const code = fs.readFileSync(path.join(dist, file), 'utf8');
    for (const [, next] of code.matchAll(
      /(?:import|export)\s*(?:[^'"()]*?from\s*)?["']\.\/([^"']+\.js)["']/g,
    ))
      visit(next);
  };
  for (const file of starts) visit(file);
  return seen;
};
const kb = (files) => Math.round([...files].reduce((sum, file) => sum + gzip(file), 0) / 1024);

let over = false;
for (const [name, budget] of Object.entries(BUDGET_KB)) {
  const starts = name === 'shell' ? ['entry.js'] : ['entry.js', ...(preload.routes?.[name] ?? [])];
  const size = kb(closure(starts));
  const verdict = size > budget ? 'OVER' : 'ok';
  console.log(`check-first-load: ${name} ${size} KB (budget ${budget} KB) ${verdict}`);
  if (size > budget) over = true;
}
// The marker as a whole string literal, so a key is never found inside a longer one (`…ban` in `…banTitle`).
// A marker is a whole string literal (`…ban` is never found in `…banTitle`), or a piece of code (`{ code }`: a module with no string of
// its own, found by a table only it holds).
const holds = (files, marker) =>
  [...files].some((file) => {
    const code = fs.readFileSync(path.join(dist, file), 'utf8');
    if (typeof marker === 'object') return code.includes(marker.code);
    return ['"', "'", '`'].some((quote) => code.includes(`${quote}${marker}${quote}`));
  });
const named = (marker) => (typeof marker === 'object' ? marker.code : marker);
const built = fs.readdirSync(dist).filter((file) => file.endsWith('.js'));
for (const [module, marker, only] of LAZY) {
  if (!holds(built, marker)) {
    console.error(
      `check-first-load: ${marker} is in no file of the build: say which string ${module} alone carries now.`,
    );
    over = true;
    continue;
  }
  for (const name of only ?? Object.keys(BUDGET_KB)) {
    const starts =
      name === 'shell' ? ['entry.js'] : ['entry.js', ...(preload.routes?.[name] ?? [])];
    if (holds(closure(starts), marker)) {
      console.error(
        `check-first-load: ${name}'s first load holds ${module}, which loads only when it is first drawn (\`import lazy\`).`,
      );
      over = true;
    }
  }
}
console.log(`check-first-load: ${LAZY.length} modules stay out of every first load`);
if (over) {
  console.error(
    'check-first-load: a first load is over its budget: something the first frame does not draw is imported statically. Find it with the' +
      " bundle's metafile and load it with `import lazy` (drawn in a `Deferred` with a skeleton), or move a name the root reads out of the file" +
      ' that holds a heavy view (a state class beside its sheet, an environment key beside its screen).',
  );
  process.exit(1);
}
