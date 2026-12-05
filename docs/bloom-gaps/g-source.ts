// The TypeScript side of the G4 and G6 repros.
export function readReference(): { status: 'loading' | 'ready'; value: any } {
  return { status: 'loading' };
}
export function useList(): { data?: any } {
  return { data: ['a', 'b'] };
}
