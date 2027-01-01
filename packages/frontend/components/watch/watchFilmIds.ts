import { create } from 'zustand';

// Film and post URLs share a UUID namespace. Keep only the routing hint in
// memory. Country, account and playback rights are checked on each film open.
const useFilmIds = create<ReadonlySet<string>>(() => new Set());

export function rememberWatchFilms(ids: Iterable<string>) {
  const known = useFilmIds.getState();
  let next: Set<string> | undefined;
  for (const id of ids) {
    if (!id || known.has(id)) continue;
    next ??= new Set(known);
    next.add(id);
  }
  if (next) useFilmIds.setState(next, true);
}

export function watchPlayerHasRail(pathname: string, ids = useFilmIds.getState()) {
  const id = /^\/watch\/([a-f0-9]+(?:-[a-f0-9]+)*)(?:\/|$)/i.exec(pathname)?.[1];
  return !!id && !ids.has(id);
}

export function useWatchPlayerHasRail(pathname: string) {
  return useFilmIds((ids) => watchPlayerHasRail(pathname, ids));
}

export function useKnownWatchFilm(id: string) {
  return useFilmIds((ids) => ids.has(id));
}
