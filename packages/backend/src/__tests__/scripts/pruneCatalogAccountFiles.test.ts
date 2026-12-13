import { describe, expect, it } from 'bun:test';
import { unusedFiles } from '../../scripts/pruneCatalogAccountFiles';

describe("the catalog account's unused files", () => {
  it('are only those no film or post names and no application references', () => {
    const file = (id: string, links: unknown[] = []) => ({
      id,
      size: 1,
      mime: 'video/webm',
      status: 'active',
      links,
    });
    const library = [
      file('film-feature'),
      file('post-media'),
      file('referenced', [{}]),
      file('orphan'),
    ];
    const named = new Set(['film-feature', 'post-media']);
    expect(unusedFiles(library, named).map((f) => f.id)).toEqual(['orphan']);
  });
});
