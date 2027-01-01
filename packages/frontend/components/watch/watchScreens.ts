// Metro moves modules shared between separate route chunks into the app's
// initial bundle. Keep the catalog, artwork and playlist views on one async edge.
export { default as WatchCatalog } from './WatchCatalog';
export { default as WatchFilm } from './WatchFilm';
export { default as PlaylistDetail } from './PlaylistDetail';
export { default as PlaylistQueue } from './PlaylistQueue';
export { default as ProfilePlaylists } from '../Profile/ProfilePlaylists';
