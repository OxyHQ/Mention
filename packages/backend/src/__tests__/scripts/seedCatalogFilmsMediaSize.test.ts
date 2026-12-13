import { describe, expect, it } from 'bun:test';
import { mediaToSize } from '../../scripts/seedCatalogFilms';

describe("a film's media whose size Oxy measured after the seed recorded it", () => {
  it('is sized from the file, once, and only where the post lacks a size', () => {
    const listed = [
      { id: 'logo', type: 'image' as const },
      { id: 'poster', type: 'image' as const, width: 720, height: 1080 },
    ];
    const named = [
      { id: 'logo', type: 'image' as const, width: 546, height: 445 },
      { id: 'logo', type: 'image' as const, width: 546, height: 445 },
      { id: 'poster', type: 'image' as const, width: 720, height: 1080 },
      { id: 'still-unmeasured', type: 'image' as const },
    ];
    expect(mediaToSize(listed, named)).toEqual([
      { id: 'logo', type: 'image', width: 546, height: 445 },
    ]);
  });
});
