// No separate downloads on native. Keep the original asynchronous screen edge.
export function withCalendar<Form>(form: Promise<Form>) {
  return form;
}
export const withChoices = withCalendar;
