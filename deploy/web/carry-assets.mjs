// Only the two content-addressed directories of the preceding, successfully
// deployed CI artifact are retained. A candidate's own bytes always win.
import { constants, copyFileSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function carryAssets(previous, dist) {
  let carried = 0;
  for (const root of ['_expo/static', 'assets']) {
    const source = join(previous, root);
    const target = join(dist, root);
    if (!lstatSync(source).isDirectory() || !lstatSync(target).isDirectory()) {
      throw new Error('Unexpected Expo assets directory');
    }
    for (const name of readdirSync(source, { recursive: true })) {
      const file = join(source, name);
      const info = lstatSync(file);
      if (info.isDirectory()) continue;
      const hashed =
        root === '_expo/static'
          ? /-[\da-f]{32}\.(?:js|css)$/
          : /\.[\da-f]{32}(?:@\d+x)?\.(?:webp|png|gif|svg|jpe?g|avif|wasm|woff2?|ttf|otf|mp[34]|m4a|ogg)$/;
      if (!info.isFile() || !hashed.test(name)) throw new Error(`Unexpected asset ${name}`);
      const next = join(target, name);
      mkdirSync(dirname(next), { recursive: true });
      try {
        copyFileSync(file, next, constants.COPYFILE_EXCL);
        carried++;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
  }
  return carried;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , previous, dist] = process.argv;
  console.log(
    `Carried ${carryAssets(previous, dist)} hashed assets from the previous web release.`,
  );
}
