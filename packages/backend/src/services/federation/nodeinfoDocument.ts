/**
 * What both NodeInfo documents say about Mention itself. A managed deployment's
 * manifest names the node; the software is Mention either way.
 */

/** The schema versions served, each at `/nodeinfo/<version>` and advertised in discovery. */
export const NODEINFO_VERSIONS = ['2.0', '2.1'] as const;

export type NodeinfoVersion = (typeof NODEINFO_VERSIONS)[number];

export const MENTION_NODEINFO = {
  software: {
    name: 'mention',
    repository: 'https://github.com/OxyHQ/Mention',
    homepage: 'https://mention.org',
  },
  node: {
    nodeName: 'Mention',
    nodeDescription: 'Mention: a social network for the web, connected to the Fediverse',
  },
} as const;

/**
 * `/.well-known/nodeinfo`. The links name the canonical web origin on every host
 * that serves it, not the federation domain: mention.earth keeps its ActivityPub
 * ids, but the instance is mention.org.
 */
export function nodeinfoDiscovery(webOrigin: string) {
  return {
    links: NODEINFO_VERSIONS.map((version) => ({
      rel: `http://nodeinfo.diaspora.software/ns/schema/${version}`,
      href: new URL(`/nodeinfo/${version}`, webOrigin).href,
    })),
  };
}

/** `software` for one schema version: `repository` and `homepage` exist from 2.1. */
export function nodeinfoSoftware(version: NodeinfoVersion, softwareVersion: string) {
  const { name, repository, homepage } = MENTION_NODEINFO.software;
  return version === '2.0'
    ? { name, version: softwareVersion }
    : { name, version: softwareVersion, repository, homepage };
}
