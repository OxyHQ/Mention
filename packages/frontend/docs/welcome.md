# The welcome (`/welcome`)

The first run of a new account. It keeps the purpose and the data of the Expo app's welcome (topics, people, the profile, and
`POST /profile/settings/welcome` so it never comes back) and nothing of its UI, which was a form: a progress header with "Step 1 of 3",
the settings topic grid, Explore's Who to follow list with a card header bolted on, a profile card with one "Edit profile" button, and
Back / Next / Done at the foot whatever the step held.

Code: `components/Welcome/` (`WelcomeScreen` the flow, `WelcomeTopics`, `WelcomePeople`, `WelcomeProfile`, `WelcomeModel` the
decisions and the writes), `app/welcome.bloom`, and the gate in the roots (`welcomeGate`, `state/ViewerSettings`).

## The flow

| Step                      | One decision                                                                                                                                | Why it pays off                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **What are you into?**    | Choose topics and follow profiles in a single grid.                                                                                         | Related topics and profiles appear as the reader picks. On desktop the reader sees Home alongside the choices. |
| **Find people to follow** | Follow a starter pack (its members' faces, Follow all in one tap) or people picked for you (one Follow each, one Follow all).               | The bottom toolbar counts what you are about to follow ("12 to follow").                                       |
| **Make it yours**         | Only while the profile lacks a photo, a name or a bio. The profile as others see it, live, and a row per field that opens Oxy's own editor. | The card changes as soon as Oxy's editor saves.                                                                |
| **You're all set**        | Go to my feed.                                                                                                                              | A check pops in, with chips of what the feed now starts from ("4 topics", "12 people").                        |

- **Never blocking.** _Not now_ sits in the toolbar of every step and goes where the person was going (`?next=`, else Home),
  recording the flow as finished. The primary action reads _Skip_ while a step holds no choice and _Next_ once it does. Back is the
  toolbar's back.
- **Progress always in sight.** The top toolbar’s accessory shows one segment per step, read as one progress bar ("Step 2 of 3").
- **Chips save on press.** The topic grid offers related topics and profiles in the same row of wrapping chips. The most
  recent choice drives suggestions after a short pause. Profile chips show an avatar and use the same Oxy follow state as
  profiles elsewhere. A second press undoes the choice. The people step skips those already chosen and submits its own
  choices in a batch when the reader moves on.
- **Topic choices** are shared with Settings: both draw `InterestPicker` (`components/Interests`) over `TopicChoices`, so a pick in
  either is chosen in the other (Settings adds a search above it). Catalogue chips follow the Oxy target and update one Mention interest after
  the follow succeeds. Friends and family belongs only to Mention. It increases the weight of followed accounts in For You.
  Signed-out visits and explicit previews keep all changes local.
- **Motion.** A step arrives along the shared x axis from the side the person is going (Bloom's `enter`, 300 ms outQuart); none under
  reduced motion (the keyframes are skipped by the runtime).
- **First paint.** Each step draws its skeletons in its own geometry (pills, pack cards, person rows).
- **Responsive.** On wide web windows, Home occupies the main panel and all welcome steps replace the right rail.
  Welcome uses a single `ScrollView` with `.topToolbar` and `.bottomToolbar` in both layouts. The two panels scroll
  independently. Successful saves refresh Home after a short pause. The usual widgets or the reader's saved Deck return when
  the flow ends. Smaller windows and native screens show the steps in one column.

## Returning from Settings

Settings → Feed settings → Customize my feed opens `/welcome?mode=feed`. It reuses the topic and people steps with the
account’s saved choices. The profile step and the completion write belong to the initial welcome. On wide windows the
right column uses Bloom’s `NavigationPanel` with its own `NavigationStack`, as Deck does. The page retains the address
and handles the destination once the welcome panel closes.

## Preview

`/welcome?preview=1` runs the whole flow on any account with nothing written: no follow, no pack use, no completion. A _Preview_
chip in the toolbar says so. The gate never sends anyone to the preview.

## Where it is triggered

The roots read the viewer's settings once per account; while the server answers `welcomeCompletedAt: null` (and only then: loading,
a failed read and a server without the field all say no), any route is replaced by `/welcome?next=<route>`.
