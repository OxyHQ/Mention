import { useEffect } from 'react';
import { create } from 'zustand';
import { Storage } from '@/utils/storage';

const CAPTIONS = 'pref:watch:captions';

/** The subtitle language Watch shows, `null` for off. The player's own controls
 * and the button under it change the same choice. */
const useCaptionPreference = create<{ language: string | null; chosen: boolean }>(() => ({
  language: null,
  chosen: false,
}));

function choose(language: string | null) {
  useCaptionPreference.setState({ language, chosen: true });
  void Storage.set(CAPTIONS, language);
}

export function useCaptionLanguage() {
  const language = useCaptionPreference((state) => state.language);
  useEffect(() => {
    if (useCaptionPreference.getState().chosen) return;
    void Storage.get<string>(CAPTIONS).then((saved) => {
      // A choice made while this was being read is the newer one.
      if (saved !== null && !useCaptionPreference.getState().chosen)
        useCaptionPreference.setState({ language: saved, chosen: true });
    });
  }, []);
  return [language, choose] as const;
}
