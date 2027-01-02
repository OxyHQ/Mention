import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LIVE_ROOM_CATEGORIES } from '@/utils/liveRoomFilters';

jest.mock('@/config', () => ({ SYRA_API_URL: 'https://api.syra.fm/api' }));
jest.mock('@/lib/oxyServices', () => ({
  oxyServices: { createLinkedClient: () => ({ client: {} }) },
}));

/**
 * The radio label is a promise to the listener (whose broadcast this is, and that
 * it is played from the station's own website), so it must exist, and name the
 * station, in every language the app ships.
 */
const LOCALES_DIR = join(__dirname, '../../../locales');
const files = readdirSync(LOCALES_DIR).filter((name) => name.endsWith('.json'));

type Agora = {
  radio?: Record<string, string>;
  category?: Record<string, string>;
  language?: Record<string, string>;
  filter?: Record<string, string>;
};
const agora = (file: string): Agora =>
  (JSON.parse(readFileSync(join(LOCALES_DIR, file), 'utf8')) as { agora: Agora }).agora;

describe('radio and room-filter strings', () => {
  it('covers all 15 locales', () => {
    expect(files).toHaveLength(15);
  });

  it.each(files)('%s names the station in the label and has every string', (file) => {
    const { radio, category, language, filter } = agora(file);
    expect(radio?.label).toContain('{{station}}');
    expect(radio?.officialSite?.trim()).toBeTruthy();
    for (const key of ['live', 'play', 'stop', 'playError'])
      expect(radio?.[key]?.trim()).toBeTruthy();
    expect(radio?.play).toContain('{{station}}');
    expect(radio?.stop).toContain('{{station}}');
    // The licence line names the licence it links to.
    expect(radio?.licence).toContain('{{licence}}');
    for (const name of ['label', ...LIVE_ROOM_CATEGORIES]) {
      expect(category?.[name]?.trim()).toBeTruthy();
    }
    expect(language?.label?.trim()).toBeTruthy();
    expect(language?.hint?.trim()).toBeTruthy();
    for (const key of ['noMatchTitle', 'noMatchSubtitle', 'clear']) {
      expect(filter?.[key]?.trim()).toBeTruthy();
    }
  });

  it('says exactly what was agreed in Spanish and English, and is translated elsewhere', () => {
    expect(agora('es.json').radio?.label).toBe(
      'Emisión oficial de {{station}}, reproducida desde su web',
    );
    expect(agora('en.json').radio?.label).toBe(
      'Official broadcast from {{station}}, played from its website',
    );
    const english = agora('en.json').radio?.label;
    for (const file of files.filter((name) => name !== 'en.json')) {
      expect(agora(file).radio?.label).not.toBe(english);
    }
  });
});
