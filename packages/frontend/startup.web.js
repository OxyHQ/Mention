// The persistent shell is mounted on every route. Keep its modules in the entry
// so Metro only needs to request the shared chunks for the selected screen.
import './app/_layout';
import './app/(app)/_layout';
import './app/(app)/(tabs)/_layout';
