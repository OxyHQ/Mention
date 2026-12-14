/**
 * What Mention's homepage says below its `<h1>` in each language it is served in
 * (`HOME_PAGE_VARIANTS`, shared-types `seo`): the "What is Mention?" section and
 * the footer's links. Server-rendered only (`homeContent`, `prerenderPages.ts`):
 * the app draws its own Home.
 *
 * The words are approved marketing copy: never say "open source", "ad-free" or
 * "no ads" here.
 */
import { LEGAL_PAGE_URLS } from './legalPages';

/** One language's section and footer. */
export interface HomePageCopy {
  aboutHeading: string;
  about: string;
  connectsHeading: string;
  /** What the "How Mention connects" line names, in order. */
  connects: readonly string[];
  factsHeading: string;
  facts: readonly string[];
  hashtagsHeading: string;
  /** The footer's links, in order, under a `<nav>` of this name. */
  footerLabel: string;
  footer: readonly { href: string; label: string }[];
}

/** Where the footer links go: the same in every language. */
const PLAY_URL = 'https://play.google.com/store/apps/details?id=org.mention.app';
const GITHUB_URL = 'https://github.com/OxyHQ/Mention';
const OXY_URL = 'https://oxy.so/';
const NEWSROOM_URL = 'https://oxy.so/newsroom/';

function footerLinks(labels: {
  play: string;
  explore: string;
  watch: string;
  github: string;
  newsroom: string;
  terms: string;
  privacy: string;
  healthPrivacy: string;
}): HomePageCopy['footer'] {
  return [
    { href: PLAY_URL, label: labels.play },
    { href: '/explore', label: labels.explore },
    { href: '/watch', label: labels.watch },
    { href: GITHUB_URL, label: labels.github },
    { href: OXY_URL, label: 'Oxy' },
    { href: NEWSROOM_URL, label: labels.newsroom },
    { href: LEGAL_PAGE_URLS.terms, label: labels.terms },
    { href: LEGAL_PAGE_URLS.privacy, label: labels.privacy },
    { href: LEGAL_PAGE_URLS.healthPrivacy, label: labels.healthPrivacy },
  ];
}

/** By the variant's `lang`. */
export const HOME_PAGE_COPY: Readonly<Record<string, HomePageCopy>> = {
  en: {
    aboutHeading: 'What is Mention?',
    about:
      'Mention is a social network built by Oxy. You can follow people, share posts, photos, videos and polls, and join conversations on the web and on Android. Mention is connected to the Fediverse over ActivityPub, so you can follow and reply to people on Mastodon and other Fediverse servers, and Bluesky posts and profiles are bridged in too. You sign in with your Oxy account. Your feed shows the people and topics you choose.',
    connectsHeading: 'How Mention connects',
    connects: ['Fediverse (ActivityPub)', 'Bluesky', 'Web', 'Android'],
    factsHeading: 'Facts',
    facts: [
      'Name: Mention. Website: https://mention.org. Built by: Oxy Platforms, Inc. (Delaware, USA).',
      'Type: consumer social network (not a social listening or media monitoring tool).',
      'Connects to: Mastodon and the Fediverse (ActivityPub), and Bluesky.',
      'Sign-in: Oxy account.',
    ],
    hashtagsHeading: 'Popular hashtags',
    footerLabel: 'Mention links',
    footer: footerLinks({
      play: 'Get Mention on Google Play',
      explore: 'Explore',
      watch: 'Mention Watch',
      github: 'Mention on GitHub',
      newsroom: 'Newsroom',
      terms: 'Terms',
      privacy: 'Privacy',
      healthPrivacy: 'Consumer Health Data Privacy',
    }),
  },
  es: {
    aboutHeading: '¿Qué es Mention?',
    about:
      'Mention es una red social creada por Oxy. Puedes seguir a personas, compartir publicaciones, fotos, vídeos y encuestas, y participar en conversaciones en la web y en Android. Mention está conectada al Fediverso mediante ActivityPub, así que puedes seguir y responder a personas de Mastodon y de otros servidores del Fediverso, y las publicaciones y los perfiles de Bluesky también llegan a través de un puente. Inicias sesión con tu cuenta de Oxy. Tu feed muestra las personas y los temas que eliges.',
    connectsHeading: 'Cómo se conecta Mention',
    connects: ['Fediverso (ActivityPub)', 'Bluesky', 'Web', 'Android'],
    factsHeading: 'Datos',
    facts: [
      'Nombre: Mention. Sitio web: https://mention.org. Creada por: Oxy Platforms, Inc. (Delaware, EE. UU.).',
      'Tipo: red social para el público general (no es una herramienta de escucha social ni de seguimiento de medios).',
      'Se conecta con: Mastodon y el Fediverso (ActivityPub), y Bluesky.',
      'Inicio de sesión: cuenta de Oxy.',
    ],
    hashtagsHeading: 'Etiquetas populares',
    footerLabel: 'Enlaces de Mention',
    footer: footerLinks({
      play: 'Descarga Mention en Google Play',
      explore: 'Explorar',
      watch: 'Mention Watch',
      github: 'Mention en GitHub',
      newsroom: 'Sala de prensa',
      terms: 'Términos',
      privacy: 'Privacidad',
      healthPrivacy: 'Privacidad de datos de salud del consumidor',
    }),
  },
  ca: {
    aboutHeading: 'Què és Mention?',
    about:
      "Mention és una xarxa social creada per Oxy. Pots seguir persones, compartir publicacions, fotos, vídeos i enquestes, i participar en converses al web i a Android. Mention està connectada al Fedivers mitjançant ActivityPub, de manera que pots seguir i respondre persones de Mastodon i d'altres servidors del Fedivers, i les publicacions i els perfils de Bluesky també hi arriben a través d'un pont. Inicies la sessió amb el teu compte d'Oxy. El teu feed mostra les persones i els temes que tries.",
    connectsHeading: 'Com es connecta Mention',
    connects: ['Fedivers (ActivityPub)', 'Bluesky', 'Web', 'Android'],
    factsHeading: 'Dades',
    facts: [
      'Nom: Mention. Lloc web: https://mention.org. Creada per: Oxy Platforms, Inc. (Delaware, EUA).',
      'Tipus: xarxa social per al públic general (no és una eina d’escolta social ni de seguiment de mitjans).',
      'Es connecta amb: Mastodon i el Fedivers (ActivityPub), i Bluesky.',
      'Inici de sessió: compte d’Oxy.',
    ],
    hashtagsHeading: 'Etiquetes populars',
    footerLabel: 'Enllaços de Mention',
    footer: footerLinks({
      play: 'Baixa Mention a Google Play',
      explore: 'Explora',
      watch: 'Mention Watch',
      github: 'Mention a GitHub',
      newsroom: 'Sala de premsa',
      terms: 'Condicions',
      privacy: 'Privadesa',
      healthPrivacy: 'Privacitat de dades de salut del consumidor',
    }),
  },
};
