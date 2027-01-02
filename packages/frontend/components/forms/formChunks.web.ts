import { use } from 'react';

// A static import from two lazy screens moves the shared control into Metro's
// startup chunk. Give each control family one async edge instead. The caller
// starts it alongside the screen, so a form never mounts with missing fields.
function formChunk<Fields extends object>(load: () => Promise<Fields>) {
  let pending: Promise<Fields> | undefined;
  let fields: Fields | undefined;
  const get = () =>
    (pending ??= load().then(
      (result) => (fields = result),
      (error: unknown) => {
        pending = undefined;
        throw error;
      },
    ));
  return {
    async withForm<Form>(form: Promise<Form>): Promise<Form> {
      const [screen] = await Promise.all([form, get()]);
      return screen;
    },
    // Reopening an editor or revealing a conditional control must stay
    // synchronous. Standalone consumers can use their own Suspense boundary.
    useFields: () => fields ?? use(get()),
  };
}

export const calendar = formChunk(() => import('./controls/calendar'));
export const choices = formChunk(() => import('./controls/choices'));
export const withCalendar = calendar.withForm;
export const withChoices = choices.withForm;
