import { Directory, File, Paths } from 'expo-file-system';

// Each save has its own directory. The metadata only names files inside that
// revision, so temporary picker URIs and iOS sandbox roots never go on disk.
const folder = (name: string) => new Directory(Paths.document, name);

export async function copyStoryFiles(
  name: string,
  files: { path: string; uri: string }[],
  check: () => void,
) {
  const directory = folder(name);
  directory.create();
  for (const { path, uri } of files) {
    check();
    if (!/^(file|content):\/\//.test(uri)) throw new Error('Expected a local story file');
    const source = new File(uri);
    const target = new File(directory, path);
    await source.copy(target);
    if (!target.exists || !target.size) throw new Error('Incomplete story file');
  }
}

export async function openStoryFiles(name: string, paths: string[]) {
  const directory = folder(name);
  const urls = paths.map((path) => {
    const file = new File(directory, path);
    if (!file.exists || !file.size) throw new Error('Missing story file');
    return file.uri;
  });
  return { urls, release: () => {} };
}

export async function removeStoryFiles(name: string) {
  const directory = folder(name);
  if (directory.exists) directory.delete();
}
