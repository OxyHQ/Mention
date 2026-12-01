/**
 * The bench builds' boot, imported first by the root layout so it runs before any module that
 * reads the network at load (the home feed's boot read).
 *
 * `EXPO_PUBLIC_BLOOM_FIXTURE=feed` (the feed bench, `feedFixture`) installs the
 * bench's network: the seeded home feed's reads answered from the fixture, everything else refused.
 *
 * The flag is compared HERE, inline, and not through `config.ts`: a production bundle inlines the
 * variable as `undefined`, Metro folds the comparison to `false` before it collects dependencies,
 * and the `require` goes with it, so another build carries only this module, empty. Read through an
 * imported constant, the fold would not happen and every build would ship the bench and its fixture.
 */
if (process.env.EXPO_PUBLIC_BLOOM_FIXTURE === 'feed') {
  require('./feedBench').installFeedBenchNetwork();
  require('./feedBenchHeap').installFeedBenchHeap();
  require('./feedBenchCounters').installFeedBenchCounters();
}
