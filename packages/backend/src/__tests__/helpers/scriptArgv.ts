/** A one-shot run's command line, for a test that drives a script in process. */
const original = process.argv;

export function stubScriptArgs(...args: string[]): void {
  process.argv = [...original.slice(0, 2), ...args];
}

export function restoreScriptArgs(): void {
  process.argv = original;
}
