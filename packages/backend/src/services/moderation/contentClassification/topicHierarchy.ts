export const TOPIC_CATEGORIES = [
  'animals',
  'art',
  'books',
  'comedy',
  'comics',
  'culture',
  'dev',
  'education',
  'finance',
  'food',
  'gaming',
  'journalism',
  'movies',
  'music',
  'nature',
  'news',
  'pets',
  'photography',
  'politics',
  'science',
  'sports',
  'tech',
  'tv',
  'writers',
] as const;

// The same hierarchy drives picker suggestions, post classification and account affinity.
export const SUBTOPICS = [
  {
    parent: 'animals',
    slug: 'wildlife',
    en: 'Wildlife',
    es: 'Fauna',
    terms: ['wild animals', 'vida silvestre'],
  },
  {
    parent: 'animals',
    slug: 'birds',
    en: 'Birds',
    es: 'Aves',
    terms: ['birdwatching', 'aves migratorias'],
  },
  {
    parent: 'art',
    slug: 'painting',
    en: 'Painting',
    es: 'Pintura',
    terms: ['watercolor', 'acuarela'],
  },
  {
    parent: 'art',
    slug: 'illustration',
    en: 'Illustration',
    es: 'Ilustración',
    terms: ['ilustraciones'],
  },
  { parent: 'books', slug: 'novels', en: 'Novels', es: 'Novelas', terms: ['novel', 'novela'] },
  {
    parent: 'books',
    slug: 'audiobooks',
    en: 'Audiobooks',
    es: 'Audiolibros',
    terms: ['audiobook', 'audiolibro'],
  },
  {
    parent: 'comedy',
    slug: 'stand-up-comedy',
    en: 'Stand-up comedy',
    es: 'Monólogos de humor',
    terms: ['standup comedy', 'monólogo cómico'],
  },
  { parent: 'comedy', slug: 'satire', en: 'Satire', es: 'Sátira', terms: ['satirical'] },
  {
    parent: 'comics',
    slug: 'graphic-novels',
    en: 'Graphic novels',
    es: 'Novelas gráficas',
    terms: ['graphic novel', 'novela gráfica'],
  },
  { parent: 'comics', slug: 'webcomics', en: 'Webcomics', es: 'Cómics web', terms: ['webcomic'] },
  { parent: 'culture', slug: 'theatre', en: 'Theatre', es: 'Teatro', terms: ['theater'] },
  { parent: 'culture', slug: 'museums', en: 'Museums', es: 'Museos', terms: ['museum', 'museo'] },
  {
    parent: 'dev',
    slug: 'open-source',
    en: 'Open source',
    es: 'Código abierto',
    terms: ['opensource'],
  },
  { parent: 'dev', slug: 'javascript', en: 'JavaScript', es: 'JavaScript', terms: ['ecmascript'] },
  {
    parent: 'education',
    slug: 'universities',
    en: 'Universities',
    es: 'Universidades',
    terms: ['university', 'universidad'],
  },
  {
    parent: 'education',
    slug: 'scholarships',
    en: 'Scholarships',
    es: 'Becas',
    terms: ['scholarship', 'beca'],
  },
  {
    parent: 'finance',
    slug: 'investing',
    en: 'Investing',
    es: 'Inversión',
    terms: ['investments', 'inversiones'],
  },
  {
    parent: 'finance',
    slug: 'cryptocurrency',
    en: 'Cryptocurrency',
    es: 'Criptomonedas',
    terms: ['bitcoin', 'ethereum'],
  },
  {
    parent: 'finance',
    slug: 'economics',
    en: 'Economics',
    es: 'Economía',
    terms: ['macroeconomics', 'macroeconomía', 'microeconomics', 'microeconomía'],
  },
  { parent: 'food', slug: 'recipes', en: 'Recipes', es: 'Recetas', terms: ['recipe', 'receta'] },
  { parent: 'food', slug: 'baking', en: 'Baking', es: 'Repostería', terms: ['pastry'] },
  {
    parent: 'gaming',
    slug: 'esports',
    en: 'Esports',
    es: 'Deportes electrónicos',
    terms: ['e-sports'],
  },
  {
    parent: 'gaming',
    slug: 'indie-games',
    en: 'Indie games',
    es: 'Juegos independientes',
    terms: ['indie game', 'juego independiente'],
  },
  {
    parent: 'journalism',
    slug: 'investigative-journalism',
    en: 'Investigative journalism',
    es: 'Periodismo de investigación',
    terms: ['investigative reporting'],
  },
  {
    parent: 'journalism',
    slug: 'press-freedom',
    en: 'Press freedom',
    es: 'Libertad de prensa',
    terms: ['freedom of the press'],
  },
  {
    parent: 'movies',
    slug: 'documentaries',
    en: 'Documentaries',
    es: 'Documentales',
    terms: ['documentary', 'documental'],
  },
  {
    parent: 'movies',
    slug: 'film-festivals',
    en: 'Film festivals',
    es: 'Festivales de cine',
    terms: ['film festival', 'festival de cine'],
  },
  { parent: 'music', slug: 'jazz', en: 'Jazz', es: 'Jazz', terms: ['smooth jazz'] },
  { parent: 'music', slug: 'hip-hop', en: 'Hip hop', es: 'Hip hop', terms: ['hip-hop'] },
  {
    parent: 'music',
    slug: 'classical-music',
    en: 'Classical music',
    es: 'Música clásica',
    terms: ['symphony orchestra', 'orquesta sinfónica'],
  },
  {
    parent: 'nature',
    slug: 'forests',
    en: 'Forests',
    es: 'Bosques',
    terms: ['rainforest', 'bosque'],
  },
  {
    parent: 'nature',
    slug: 'national-parks',
    en: 'National parks',
    es: 'Parques nacionales',
    terms: ['national park', 'parque nacional'],
  },
  {
    parent: 'news',
    slug: 'breaking-news',
    en: 'Breaking news',
    es: 'Última hora',
    terms: ['developing story'],
  },
  {
    parent: 'news',
    slug: 'world-news',
    en: 'World news',
    es: 'Noticias internacionales',
    terms: ['international news'],
  },
  {
    parent: 'pets',
    slug: 'dogs',
    en: 'Dogs',
    es: 'Perros',
    terms: ['puppy', 'my dog', 'mi perro', 'cachorro'],
  },
  {
    parent: 'pets',
    slug: 'cats',
    en: 'Cats',
    es: 'Gatos',
    terms: ['kitten', 'my cat', 'mi gato', 'gatito'],
  },
  {
    parent: 'photography',
    slug: 'street-photography',
    en: 'Street photography',
    es: 'Fotografía callejera',
    terms: ['streetphoto'],
  },
  {
    parent: 'photography',
    slug: 'landscape-photography',
    en: 'Landscape photography',
    es: 'Fotografía de paisaje',
    terms: ['fotografía de paisajes'],
  },
  {
    parent: 'politics',
    slug: 'elections',
    en: 'Elections',
    es: 'Elecciones',
    terms: [
      'election',
      'campaña electoral',
      'junta electoral',
      'voto por correo',
      'recuento de votos',
      'mesa electoral',
      'candidato presidencial',
      'candidata presidencial',
      'vota al',
      'vota por el partido',
      'coalición electoral',
      'jornada electoral',
      'urna electoral',
      'elecciones generales',
      'run for office',
      'running for office',
      'ran for office',
      'run for public office',
      'running for public office',
      'run for president',
      'running for president',
      'presentarse a las elecciones',
      'candidatura a la presidencia',
      'candidato a la alcaldía',
      'candidata a la alcaldía',
      'el electorado',
      'votantes indecisos',
      'registered voters',
      'undecided voters',
      'ballot measure',
      'polling station',
      'presidential candidate',
    ],
  },
  {
    parent: 'politics',
    slug: 'foreign-policy',
    en: 'Foreign policy',
    es: 'Política exterior',
    terms: [
      'foreign affairs',
      'asuntos exteriores',
      'foreign ministry',
      'relaciones diplomáticas',
      'diplomatic relations',
      'sanciones internacionales',
      'international sanctions',
      'sanciones económicas',
      'sanciones de estados unidos',
      'bloqueo económico',
      'embargo comercial',
      'economic sanctions',
      'us sanctions',
      'u.s. sanctions',
      'fuel blockade',
      'trade embargo',
      'negociaciones de paz',
      'peace negotiations',
      'acuerdo de paz',
      'peace agreement',
      'alto el fuego',
      'ceasefire',
      'doctrina dahiya',
      'dahiya doctrine',
      'ocupación militar',
      'military occupation',
      'territorios ocupados',
      'occupied territories',
      'colonos israelíes',
      'israeli settlers',
      'ocupación israelí',
      'israeli occupation',
      'derecho internacional humanitario',
      'international humanitarian law',
      'estado palestino',
      'palestinian state',
      'consejo de seguridad de la onu',
      'un security council',
    ],
  },
  {
    parent: 'politics',
    slug: 'parliament',
    en: 'Parliament',
    es: 'Parlamento',
    terms: [
      'senate',
      'senado',
      'congressman',
      'congresswoman',
      'congressmen',
      'congresswomen',
      'member of congress',
      'member of parliament',
      'congresista',
      'congresistas',
      'escaño parlamentario',
    ],
  },
  {
    parent: 'science',
    slug: 'astronomy',
    en: 'Astronomy',
    es: 'Astronomía',
    terms: [
      'telescope',
      'telescopio',
      'telescopio espacial',
      'exoplaneta',
      'exoplanet',
      'sistema solar',
      'solar system',
      'observatorio astronómico',
      'astronomical observatory',
      'astrofísica',
      'astrophysics',
      'agujero negro supermasivo',
      'supermassive black hole',
      'exoplanets',
      'exoplanetas',
      'astrónomos',
      'astronomers',
      'nave espacial',
      'spacecraft',
      'misión espacial',
      'space mission',
      'orbitador',
      'orbitadores',
      'galaxias',
      'galaxies',
      'cosmología',
      'cosmology',
      'cometa interestelar',
      'interstellar comet',
    ],
  },
  {
    parent: 'science',
    slug: 'biology',
    en: 'Biology',
    es: 'Biología',
    terms: [
      'molecular biology',
      'biología molecular',
      'biología celular',
      'cell biology',
      'biotecnología',
      'microbiología',
      'microbiology',
      'secuenciación del genoma',
      'genome sequencing',
      'genética molecular',
      'molecular genetics',
      'mutación genética',
      'mutaciones genéticas',
      'genetic mutation',
      'genetic mutations',
      'genoma humano',
      'human genome',
      'expresión génica',
      'gene expression',
      'mecanismo biológico',
      'mecanismos biológicos',
      'biological mechanism',
      'biological mechanisms',
      'biología evolutiva',
      'evolutionary biology',
      'evolución humana',
      'human evolution',
      'homo erectus',
      // A comparison with the lifespan of our species need not be about biology.
      'origen del homo sapiens',
      'evolución del homo sapiens',
      'evolution of homo sapiens',
      'origins of homo sapiens',
      'biodiversidad',
      'biodiversity',
      'neurobiología',
      'neurobiology',
    ],
  },
  {
    parent: 'science',
    slug: 'physics',
    en: 'Physics',
    // The short label is ambiguous in prose (e.g. actividad física).
    es: 'Física cuántica',
    displayEs: 'Física',
    terms: [
      'quantum physics',
      'quantum mechanics',
      'mecánica cuántica',
      'física de partículas',
      'particle physics',
      'acelerador de partículas',
      'particle accelerator',
      'física nuclear',
      'nuclear physics',
      'neutrino',
      'neutrinos',
      'superconductividad',
      'superconductivity',
      'física del estado sólido',
      'solid state physics',
      'física fundamental',
      'fundamental physics',
      'materia oscura',
      'dark matter',
      'energía oscura',
      'dark energy',
      'ondas gravitacionales',
      'gravitational waves',
      'termodinámica',
      'thermodynamics',
      'mecánica de fluidos',
      'fluid mechanics',
    ],
  },
  {
    parent: 'sports',
    slug: 'football',
    en: 'Football',
    es: 'Fútbol',
    terms: [
      'soccer',
      'champions league',
      'futbol',
      'futbolista',
      'futbolistas',
      'la liga española',
      'laliga',
      'premier league',
      'liga de campeones',
      'champions femenina',
      'europa league',
      'liga mx',
      'copa libertadores',
      'balón de oro',
      'mundial de clubes',
      'fútbol sala',
      'fuera de juego',
      'tarjeta roja',
      'gol en el descuento',
      'tanda de penaltis',
      'fifa world cup',
      'soccer player',
      'footballer',
    ],
  },
  {
    parent: 'sports',
    slug: 'basketball',
    en: 'Basketball',
    es: 'Baloncesto',
    terms: [
      'nba',
      'básquet',
      'basquet',
      'básquetbol',
      'basquetbol',
      'wnba',
      'baloncestista',
      'euroliga',
      'liga acb',
      'eurobasket',
      'basketball player',
    ],
  },
  {
    parent: 'sports',
    slug: 'tennis',
    en: 'Tennis',
    es: 'Tenis',
    terms: [
      'wimbledon',
      'roland garros',
      'tenista',
      'tenistas',
      'atp tour',
      'wta tour',
      'copa davis',
    ],
  },
  {
    parent: 'tech',
    slug: 'cybersecurity',
    en: 'Cybersecurity',
    es: 'Ciberseguridad',
    terms: ['ransomware'],
  },
  {
    parent: 'tech',
    slug: 'robotics',
    en: 'Robotics',
    es: 'Robótica',
    terms: ['industrial robots'],
  },
  {
    parent: 'tech',
    slug: 'ai',
    en: 'Artificial intelligence',
    es: 'Inteligencia artificial',
    terms: ['machine learning', 'aprendizaje automático'],
  },
  {
    parent: 'tv',
    slug: 'tv-series',
    en: 'TV series',
    es: 'Series de televisión',
    terms: ['serie de televisión', 'season finale', 'final de temporada'],
  },
  {
    parent: 'tv',
    slug: 'reality-tv',
    en: 'Reality TV',
    es: 'Telerrealidad',
    terms: ['reality show'],
  },
  {
    parent: 'writers',
    slug: 'creative-writing',
    en: 'Creative writing',
    es: 'Escritura creativa',
    terms: ['writing prompt'],
  },
  { parent: 'writers', slug: 'poetry', en: 'Poetry', es: 'Poesía', terms: ['poems', 'poemas'] },
] as const satisfies readonly {
  parent: (typeof TOPIC_CATEGORIES)[number];
  slug: string;
  en: string;
  es: string;
  displayEs?: string;
  terms: readonly string[];
}[];

/** Only spelling variants of a reviewed label. Related terms such as
 * telescope can support a classification but never identify the same trend.
 * Keep ñ distinct and never apply accent folding to arbitrary prose. */
export function topicLabelVariants(label: string): string[] {
  const plain = label
    .normalize('NFD')
    .replace(/\u0301/gu, '')
    .normalize('NFC');
  return [...new Set([label, plain, label.replace(/[ -]/g, ''), plain.replace(/[ -]/g, '')])];
}

export function spanishTopicLabel(item: (typeof SUBTOPICS)[number]): string {
  return 'displayEs' in item ? item.displayEs : item.es;
}

const bySlug = new Map<string, (typeof SUBTOPICS)[number]>(SUBTOPICS.map((t) => [t.slug, t]));

// Use a single broad topic for both page quotas and inter-page spacing.
// A generic news tag often precedes the subject, e.g. news / parliament.
export function varietyTopic(names?: readonly string[]): string | undefined {
  let first: string | undefined;
  for (const raw of names ?? []) {
    const name = raw.toLowerCase().trim();
    if (!name) continue;
    const root = bySlug.get(name.replace(/[ _]+/g, '-'))?.parent ?? name;
    first ??= root;
    if (root !== 'news' && root !== 'journalism') return root;
  }
  return first;
}

export function withParentTopics(names: readonly string[]): string[] {
  const result = new Set<string>();
  for (const name of names) {
    const child = bySlug.get(name.replace(/[ _]+/g, '-'));
    if (child) result.add(child.parent);
    result.add(child?.slug ?? name);
  }
  return [...result];
}

// Older classifications can carry only the child or a snake_case name.
// Resolve aliases before the indexed query, never on every row in Postgres.
export function topicCoverage(topic: string, hidden: ReadonlySet<string> = new Set()): string[] {
  const parent = bySlug.get(topic)?.parent;
  if (hidden.has(topic) || (parent && hidden.has(parent))) return [];
  const terms = new Set([topic]);
  for (const child of SUBTOPICS) {
    if ((child.parent === topic || child.slug === topic) && !hidden.has(child.slug)) {
      terms.add(child.slug);
      terms.add(child.slug.replaceAll('-', '_'));
    }
  }
  if (terms.has('ai')) {
    terms.add('machine_learning');
    terms.add('artificial_intelligence');
  }
  if (terms.has('tv')) terms.add('television');
  return [...terms].filter((t) => !hidden.has(t));
}

export function expandSubjects(names: readonly string[]): string[] {
  return [...new Set(names.flatMap((name) => topicCoverage(name)))];
}
