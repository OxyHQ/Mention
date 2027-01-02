// The origin-private file system keeps binary assets out of JSON and does not
// require a public URL or a user-selected save location.
export async function copyStoryFiles(
  name: string,
  files: { path: string; uri: string }[],
  check: () => void,
) {
  const root = await navigator.storage.getDirectory();
  const directory = await root.getDirectoryHandle(name, { create: true });
  for (const { path, uri } of files) {
    check();
    if (
      !(uri.startsWith('blob:') && new URL(uri).origin === location.origin) &&
      !/^data:(image|video)\/[\w.+-]+;base64,/.test(uri)
    )
      throw new Error('Expected a local story file');
    const response = await fetch(uri);
    const blob = await response.blob();
    if (!response.ok || !blob.size) throw new Error('Missing story file');
    check();
    const target = await directory.getFileHandle(path, { create: true });
    const writer = await target.createWritable();
    try {
      await writer.write(blob);
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    }
  }
}

export async function openStoryFiles(name: string, paths: string[]) {
  const urls: string[] = [];
  const release = () => {
    for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  };
  if (paths.length) {
    const root = await navigator.storage.getDirectory();
    const directory = await root.getDirectoryHandle(name);
    try {
      for (const path of paths) {
        const file = await (await directory.getFileHandle(path)).getFile();
        if (!file.size) throw new Error('Missing story file');
        urls.push(URL.createObjectURL(file));
      }
    } catch (error) {
      release();
      throw error;
    }
  }
  return { urls, release };
}

export async function removeStoryFiles(name: string) {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry(name, { recursive: true });
}
