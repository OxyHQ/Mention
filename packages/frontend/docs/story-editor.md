# Story editor and stickers

Mention's story maker works as Instagram's: a canvas where every item is placed by hand, and the full sticker tray. One editor on
every platform (`StoryComposer.bloom`): Android and iOS start from the camera page, the web from the reader's "+" with a picture or a
video from the device's files (the editor's More, Gallery, or dropped onto the editor: Bloom's `FileDrop`). The web bakes the story the
same way, with the browser's means (Bloom's `MediaRender`): the layers drawn as the page draws them, a picture on a canvas, a video
recorded from a canvas with its sound (MP4 where the browser records one, else WebM).

## Who owns what

| Area                            | Where                                                              | What                                                                                                                                                                                                                                                                                     |
| ------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contract and rules              | Mention `packages/backend`, `packages/shared-types` (PR to `main`) | layer kinds and their config, response tables, endpoints, realtime, notifications, countdown job                                                                                                                                                                                         |
| Gestures                        | Bloom `compiler`, `runtime/web`, `runtime/android`                 | `.drag` also gives where the finger went down (`startX`, `startY`), `.pinch` also gives the two fingers' turn (`rotation`, degrees), `.onShake`                                                                                                                                          |
| Sticker visuals and canvas math | Bloom `ui/social` (`Stories`)                                      | every sticker drawn the same in the editor and the viewer (`StoryOverlayContent`), its interaction in the viewer through `storyStickerActions`, reveal blur, music snippet, the author's results; pure functions for moving, scaling, turning, snapping, the trash zone and stroke paths |
| Editor                          | Mention `components/StoryMaker`                                    | the canvas, text tool, drawing tool, sticker tray and its pickers, draft, publish                                                                                                                                                                                                        |
| Viewer actions                  | Mention `components/MentionStories`                                | votes, slides, answers, reminders, add yours, responses sheets, live results, where a tap leads                                                                                                                                                                                          |

## Layers

A layer is Bloom's `StoryOverlay`: `kind`, centre `x`/`y` (fractions of the 9:16 frame), `scale` (0.2 to 5), `rotation` (degrees),
its words, picture, link and its `sticker` config. Stored as `story_overlays` rows (`data` jsonb holds the config).

| Sticker                        | Stored                                                       | Viewer                                                              |
| ------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------------- |
| Text                           | `text` + `style` (face, colour, background, alignment, size) | drawn                                                               |
| Drawing                        | `drawing.strokes` (tool, colour, width, points as fractions) | drawn as paths                                                      |
| @mention                       | `mention`, `mentionedUserId` (notified)                      | opens the profile                                                   |
| #hashtag                       | `hashtag`, the tag                                           | opens `/hashtag/<tag>`                                              |
| Location                       | `location` (name, place id, lat/lon; Oxy's location search)  | opens search for the place                                          |
| Link                           | `link`, https                                                | opens the link                                                      |
| Music                          | `music` (Syra track, start second; preview derived)          | plays the 30 s snippet, author row line                             |
| Photo / Frames                 | `photo` + `mediaId`, frame `polaroid` with caption and time  | Frames develops on a shake (a press held on the web)                |
| GIF                            | `gif` + `mediaId` (Klipy through `/gifs/use`)                | loops muted                                                         |
| Sticker                        | `sticker`, Oxy sticker catalogue image                       | drawn                                                               |
| Emoji reaction                 | `emoji`                                                      | a tap sends that reaction                                           |
| Avatar                         | `avatar`, the author's Oxy picture                           | drawn                                                               |
| Poll                           | `poll.options` (2 to 4), question                            | a tap votes; results after voting, live for the author              |
| Emoji slider                   | `slider.emoji`, question                                     | drag, average after                                                 |
| Questions                      | `question`, prompt (`answer` when re-shared)                 | a tap answers; the author reads answers and shares one as a story   |
| Countdown                      | `countdown.endsAt`, title                                    | a tap sets a reminder, notified at the end                          |
| Add yours (+ music, templates) | `add_yours.variant`, prompt                                  | "Add yours" opens the composer answering it; the chain of responses |
| Reveal                         | `reveal`, prompt                                             | the story is blurred until the viewer replies or reacts (kept)      |

The viewer's author row names a sticker story's kind ("Frames by Mention", "Reveal by Mention", "Add yours by Mention").

## Editor

- Canvas: background from the media (cover or contain over its blur), a colour or a gradient taken from the photo or shared clip.
- Each layer: drag moves it (centre guides snap at the middle, shown while held), pinch scales and turns it, a tap brings it to the
  front (a text layer opens the text tool), dropping it on the trash zone at the foot deletes it.
- Text tool: faces (Inter classic, light, strong; display serif; mono typewriter; neon glow), colours, background none / solid /
  translucent, alignment, size.
- Drawing tool: pen, marker, highlighter, neon, eraser; colours; width; undo.
- Sticker tray: a bottom sheet with search, the chips grid, then GIFs and stickers.
- Picture or video: two fingers move, size and turn it over a gradient read from it (`MediaRender.probe`); one finger swiped across
  it changes the colour filter (`StoryFilters.bloom`, drawn live by Bloom's `Filtered`, its name shown in the middle).
- The keyboard rises over the editor (its sheet says `.keyboardAvoiding(false)`): the card stays put and the text tool pads itself.
- Tools as Instagram's: text, stickers, music, the brush and effects (the next colour filter) before the chevron; behind it
  @mention, Save (the story baked on the phone into its photos, Bloom's `PhotoLibrary.save`) and More. A picture or a video has
  the caption line at the card's foot ("Add a caption…"), sent as the story's `text` and shown by the viewer under it (the server
  keeps it from PR #2632). Leaving asks Discard (red), Save draft or Keep editing, in that order.
- Draft saved on the device; publish to everyone or close friends.

## Baked on the device

Sharing makes the story's file on the phone, as Instagram does (`StoryComposer.bake`, Bloom's `MediaRender`): the media placed and
filtered over its gradient (or a colour story's own), the layers `storyLayerBaked` names (words, the drawing, still stickers, an avatar,
a plain photo) recorded by a `SnapshotView` and drawn over it at 1080 × 1920. A picture becomes a JPEG; a video is re-encoded on the
device (Media3 Transformer, hardware H.264, its sound kept). The file is sent `fit: cover` and only the other layers go as overlays
(poll, question, slider, countdown, add yours, reveal, mention, hashtag, location, link, music, GIF and animated sticker, reaction,
Frames' photo): the viewer draws them and acts on them. In the editor those lie over the baked ones, as the story will show them.
When the file cannot be made the story is shared as its parts, as before. No backend change: `fit`, `kind` and `overlays` already say it.

## The camera's other modes

- Boomerang (the rail): a 1.2 s moment, its first second forwards and backwards three times (`MediaRender.boomerang`), into the editor.
- CLIP (`StoryClipCamera.native.bloom`, Instagram's Reels camera): parts recorded at a speed (0.3x to 3x) up to a length (15, 30, 60,
  90 s), a timer, the bar across the top, the last part taken back; Next lists the parts to trim, reorder and delete; Next again joins
  them on the device (`MediaRender.join`) and hands the clip to `/video-upload` (`ClipHandoff`), which publishes it as a clip. Its
  Audio picks a song from Mention's music search: heard while each part records and laid under the clip in place of its sound.
- LIVE (`StoryLiveSetup.native.bloom`): Mention's live is an audio room. The setup (a title, who may speak) goes to Live Rooms
  (`LiveSetupHandoff`), which creates and starts the room and opens it.

## Backend

Additive: new layer kinds and columns, `story_poll_votes`, `story_slider_values`, `story_question_answers`,
`story_countdown_reminders`, `story_add_yours`, `story_reveal_unlocks`; only the author reads responses, every act passes the
story's own visibility (blocks, audience); `story:sticker` to the author's socket room; notifications `story_countdown`,
`story_answer`, `story_add_yours`; a leader-gated countdown job. Migrations `pre`, notifications' check alone in its file then
validated.
