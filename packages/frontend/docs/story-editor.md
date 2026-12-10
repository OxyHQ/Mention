# Story editor and stickers

Mention's story maker works as Instagram's: a canvas where every item is placed by hand, and the full sticker tray. Native only
(Android, iOS later); the web views, answers and votes but never makes a story (`STORY_CREATION`).

## Who owns what

| Area | Where | What |
|---|---|---|
| Contract and rules | Mention `packages/backend`, `packages/shared-types` (PR to `main`) | layer kinds and their config, response tables, endpoints, realtime, notifications, countdown job |
| Gestures | Bloom `compiler`, `runtime/web`, `runtime/android` | `.drag` also gives where the finger went down (`startX`, `startY`), `.pinch` also gives the two fingers' turn (`rotation`, degrees), `.onShake` |
| Sticker visuals and canvas math | Bloom `ui/social` (`Stories`) | every sticker drawn the same in the editor and the viewer (`StoryOverlayContent`), its interaction in the viewer through `storyStickerActions`, reveal blur, music snippet, the author's results; pure functions for moving, scaling, turning, snapping, the trash zone and stroke paths |
| Editor | Mention `components/StoryMaker` | the canvas, text tool, drawing tool, sticker tray and its pickers, draft, publish |
| Viewer actions | Mention `components/MentionStories` | votes, slides, answers, reminders, add yours, responses sheets, live results, where a tap leads |

## Layers

A layer is Bloom's `StoryOverlay`: `kind`, centre `x`/`y` (fractions of the 9:16 frame), `scale` (0.2 to 5), `rotation` (degrees),
its words, picture, link and its `sticker` config. Stored as `story_overlays` rows (`data` jsonb holds the config).

| Sticker | Stored | Viewer |
|---|---|---|
| Text | `text` + `style` (face, colour, background, alignment, size) | drawn |
| Drawing | `drawing.strokes` (tool, colour, width, points as fractions) | drawn as paths |
| @mention | `mention`, `mentionedUserId` (notified) | opens the profile |
| #hashtag | `hashtag`, the tag | opens `/hashtag/<tag>` |
| Location | `location` (name, place id, lat/lon; Oxy's location search) | opens search for the place |
| Link | `link`, https | opens the link |
| Music | `music` (Syra track, start second; preview derived) | plays the 30 s snippet, author row line |
| Photo / Frames | `photo` + `mediaId`, frame `polaroid` with caption and time | Frames develops on a shake (a press held on the web) |
| GIF | `gif` + `mediaId` (Klipy through `/gifs/use`) | loops muted |
| Sticker | `sticker`, Oxy sticker catalogue image | drawn |
| Emoji reaction | `emoji` | a tap sends that reaction |
| Avatar | `avatar`, the author's Oxy picture | drawn |
| Poll | `poll.options` (2 to 4), question | a tap votes; results after voting, live for the author |
| Emoji slider | `slider.emoji`, question | drag, average after |
| Questions | `question`, prompt (`answer` when re-shared) | a tap answers; the author reads answers and shares one as a story |
| Countdown | `countdown.endsAt`, title | a tap sets a reminder, notified at the end |
| Add yours (+ music, templates) | `add_yours.variant`, prompt | "Add yours" opens the composer answering it; the chain of responses |
| Reveal | `reveal`, prompt | the story is blurred until the viewer replies or reacts (kept) |
| Cutouts | not built: no segmentation service in Oxy or on the device | follow-up |

The viewer's author row names a sticker story's kind ("Frames by Mention", "Reveal by Mention", "Add yours by Mention").

## Editor

- Canvas: background from the media (cover or contain over its blur), a colour or a gradient taken from the photo or shared clip.
- Each layer: drag moves it (centre guides snap at the middle, shown while held), pinch scales and turns it, a tap brings it to the
  front (a text layer opens the text tool), dropping it on the trash zone at the foot deletes it.
- Text tool: faces (Inter classic, light, strong; display serif; mono typewriter; neon glow), colours, background none / solid /
  translucent, alignment, size.
- Drawing tool: pen, marker, highlighter, neon, eraser; colours; width; undo.
- Sticker tray: a bottom sheet with search, the chips grid, then GIFs and stickers.
- Draft saved on the device; publish to everyone or close friends.

## Backend

Additive: new layer kinds and columns, `story_poll_votes`, `story_slider_values`, `story_question_answers`,
`story_countdown_reminders`, `story_add_yours`, `story_reveal_unlocks`; only the author reads responses, every act passes the
story's own visibility (blocks, audience); `story:sticker` to the author's socket room; notifications `story_countdown`,
`story_answer`, `story_add_yours`; a leader-gated countdown job. Migrations `pre`, notifications' check alone in its file then
validated.
