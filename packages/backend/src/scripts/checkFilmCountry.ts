/**
 * Read-only: how a film's addresses answer the reader this machine is (docs/film-catalog.md "Checking a
 * limit from outside"). Run it from a country the film is shown in to learn its addresses, and from a
 * country it is not to see that none of them answers.
 *
 *   bun packages/backend/src/scripts/checkFilmCountry.ts --film=city-lights-1931 --expect=allowed --save-addresses=film.json
 *   bun packages/backend/src/scripts/checkFilmCountry.ts --film=city-lights-1931 --expect=blocked --addresses=film.json
 *
 * `--film` is the film's id or slug. Without `--addresses` the addresses come from the film's API answer,
 * which a reader outside the film's countries is refused (451), so the run says so and stops: save them
 * from a run inside, and check them here. The first line says where the requests leave the network, as
 * Cloudflare sees it (country and data centre): report that, not where you believe the machine is.
 * `--expect=blocked` exits 1 unless every address, at the end of its redirects, answers 451;
 * `--expect=allowed` unless every one answers 2xx. An address Cloudflare challenges has no answer of its
 * own: it is reported as such and the run exits 1, and nothing here answers a challenge or names a
 * country the request did not come from. `--api` and `--site` default to the production hosts.
 */

import { readFile, writeFile } from 'node:fs/promises';
import type { CatalogFilmDetail } from '@mention/shared-types';
import {
  describeHop,
  filmAddresses,
  probeAll,
  siteAddresses,
  vantage,
  verdict,
  type Expectation,
  type FetchLike,
  type FilmAddress,
} from './lib/filmCountryCheck';
import { parseScriptArgs } from './lib/scriptArgs';

const get: FetchLike = (url, init) => fetch(url, init);

async function main(): Promise<void> {
  const args = parseScriptArgs(['film', 'expect', 'addresses', 'save-addresses', 'api', 'site']);
  const film = args.film?.trim();
  const expect = args.expect?.trim();
  if (!film || (expect !== 'allowed' && expect !== 'blocked')) {
    throw new Error(
      'Usage: --film=<id or slug> --expect=allowed|blocked [--addresses=<file>] [--save-addresses=<file>]',
    );
  }
  const api = (args.api?.trim() || 'https://api.mention.org').replace(/\/+$/, '');
  const site = (args.site?.trim() || 'https://mention.org').replace(/\/+$/, '');
  const where = await vantage(get);
  console.log(`vantage: requests leave from ${where.country} (Cloudflare ${where.colo})`);

  const answer = await fetch(`${api}/watch/films/${encodeURIComponent(film)}`);
  console.log(`film API: ${answer.status}`);
  let addresses: FilmAddress[] = [];
  let filmId = film;
  if (answer.ok) {
    const detail = (await answer.json()) as CatalogFilmDetail;
    filmId = detail.id;
    addresses = filmAddresses(detail);
    if (args['save-addresses']) {
      await writeFile(
        args['save-addresses'],
        `${JSON.stringify({ filmId, addresses }, null, 2)}\n`,
      );
      console.log(`saved ${addresses.length} addresses to ${args['save-addresses']}`);
    }
  } else if (args.addresses) {
    const saved = JSON.parse(await readFile(args.addresses, 'utf8')) as {
      filmId: string;
      addresses: FilmAddress[];
    };
    filmId = saved.filmId;
    addresses = saved.addresses;
  } else {
    console.log(
      answer.status === 451
        ? 'the film API refuses this reader, so it names no address here; pass --addresses=<file> saved by a run inside its countries'
        : 'the film API did not answer 200 or 451',
    );
  }

  const probes = await probeAll(get, [...siteAddresses(site, filmId), ...addresses]);
  for (const probe of probes) {
    console.log(`\n${probe.label}: ${probe.url}`);
    for (const hop of probe.hops) console.log(`  ${describeHop(hop)}`);
  }
  // The film's API answer is itself one of the surfaces: 451 to a reader outside, 200 to one inside.
  const apiStatus = {
    label: 'film API',
    url: `${api}/watch/films/${film}`,
    hops: [{ url: `${api}/watch/films/${film}`, status: answer.status }],
  };
  const result = verdict([apiStatus, ...probes], expect as Expectation);
  for (const item of result.failures)
    console.log(`FAIL ${item.label}: ${item.status} (expected ${expect})`);
  for (const item of result.inconclusive)
    console.log(`NO ANSWER ${item.label}: Cloudflare challenge`);
  const missing = addresses.length === 0 ? ' (no file address was probed)' : '';
  console.log(
    `\n${result.ok && addresses.length > 0 ? 'OK' : 'NOT OK'}: ${probes.length} address(es) checked from ${where.country}, expected ${expect}${missing}`,
  );
  process.exit(result.ok && addresses.length > 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
