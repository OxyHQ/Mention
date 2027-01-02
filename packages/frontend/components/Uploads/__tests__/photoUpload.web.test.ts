import { encodedPhoto, photoHeader } from '../photoFile.web';

it('only inspects a bounded slice of an existing browser file', async () => {
  const slice = jest.fn(() => ({ arrayBuffer: async () => Uint8Array.of(1, 2, 3).buffer }));
  const file = { size: 20, slice, type: 'image/jpeg' } as unknown as File;
  const shot = { uri: 'blob:input', kind: 'image', mimeType: 'image/jpeg', file } as const;
  expect(await photoHeader({ ...shot, file: undefined }, 3)).toBeUndefined();
  expect(await photoHeader({ ...shot, uri: 'file:///test' }, 3)).toBeUndefined();
  expect(await photoHeader(shot, 40)).toBeUndefined();
  expect(slice).not.toHaveBeenCalled();
  expect(await photoHeader(shot, 3)).toEqual({ size: 20, bytes: Uint8Array.of(1, 2, 3) });
  expect(slice).toHaveBeenCalledWith(0, 3);
});

it('passes only the newly encoded browser blob to Oxy and releases the object URL on all paths', async () => {
  const file = Object.getOwnPropertyDescriptor(globalThis, 'File');
  const revoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  const release = jest.fn();
  Object.defineProperty(URL, 'revokeObjectURL', { value: release, configurable: true });
  const fetchMock = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue({ blob: async () => ({ type: 'image/png', size: 120 }) } as Response);
  Object.defineProperty(globalThis, 'File', {
    value: class {
      name: string;
      type: string;
      constructor(_parts: unknown[], name: string, options: { type: string }) {
        this.name = name;
        this.type = options.type;
      }
    },
    configurable: true,
  });
  try {
    expect(await encodedPhoto('file:///input', 'image/png', 'x.png')).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
    const result = await encodedPhoto('blob:output', 'image/png', 'x.png');
    expect(result?.file).toMatchObject({ type: 'image/png', name: 'x.png' });
    expect(await encodedPhoto('blob:mismatch', 'image/jpeg', 'x.jpg')).toBeUndefined();
    expect(release.mock.calls).toEqual([['blob:output'], ['blob:mismatch']]);
  } finally {
    fetchMock.mockRestore();
    if (file) Object.defineProperty(globalThis, 'File', file);
    else Reflect.deleteProperty(globalThis, 'File');
    if (revoke) Object.defineProperty(URL, 'revokeObjectURL', revoke);
    else Reflect.deleteProperty(URL, 'revokeObjectURL');
  }
});
