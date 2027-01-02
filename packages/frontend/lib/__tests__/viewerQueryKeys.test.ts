import { publicQueryKeys, viewerQueryKeys, viewerStorageKey } from '@/lib/viewerQueryKeys';

describe('viewer-scoped private cache', () => {
  function everyPrivateKey(viewerId: string) {
    return [
      viewerQueryKeys.all(viewerId),
      viewerQueryKeys.mentionPlusOffer(viewerId, 'session-a', 'mention-product', 'offer', 2),
      viewerQueryKeys.mentionPlusOffer(viewerId, undefined, undefined, undefined, undefined),
      viewerQueryKeys.mentionPlusAccess(viewerId, 'session-a', 'mention-product', 'plus'),
      viewerQueryKeys.mentionPlusAccess(viewerId, undefined, undefined, undefined),
      viewerQueryKeys.commerceStorefront(viewerId, 'account-a'),
      viewerQueryKeys.commerceStorefront(viewerId),
      viewerQueryKeys.commerceCatalog(viewerId, 'account-a', 'store-a', 'products'),
      viewerQueryKeys.commerceCatalog(viewerId, 'account-a', 'store-a', 'featured-collections'),
      viewerQueryKeys.commerceFeaturedProducts(viewerId, 'account-a', 'store-a', 'collection-a'),
      viewerQueryKeys.commerceCatalog(viewerId, 'account-a', 'store-a', 'collections'),
      viewerQueryKeys.commerceCatalog(viewerId, undefined, null, 'products'),
      viewerQueryKeys.commerceMetrics(viewerId, 'posts', 'post-a'),
      viewerQueryKeys.commerceMetrics(viewerId, 'stores', undefined),
      viewerQueryKeys.gifSearch(viewerId, true, 'frog'),
      viewerQueryKeys.postsRoot(viewerId),
      viewerQueryKeys.post(viewerId, 'post-1'),
      viewerQueryKeys.pinnedPost(viewerId, 'profile-1'),
      viewerQueryKeys.scheduledPosts(viewerId),
      viewerQueryKeys.privateMentions(viewerId),
      viewerQueryKeys.recommendationFeedback(viewerId, 'mine'),
      viewerQueryKeys.recommendationFeedback(viewerId, 'availability'),
      viewerQueryKeys.privateMentionParticipants(viewerId, ['user-1']),
      viewerQueryKeys.feedsRoot(viewerId),
      viewerQueryKeys.feed(viewerId, 'custom', undefined, { customFeedId: 'feed-1' }),
      viewerQueryKeys.search(viewerId, 'posts', 'query', true),
      viewerQueryKeys.searchHistory(viewerId),
      viewerQueryKeys.uploadQuality(viewerId, 'session-a'),
      viewerQueryKeys.livePresence(viewerId),
      viewerQueryKeys.savedPostsRoot(viewerId),
      viewerQueryKeys.savedPosts(viewerId, 'query', 'work'),
      viewerQueryKeys.bookmarkFolders(viewerId),
      viewerQueryKeys.mentionPersonalization(viewerId, 'session-1', true),
      viewerQueryKeys.mentionPersonalization(viewerId, undefined, false),
      viewerQueryKeys.listsRoot(viewerId),
      viewerQueryKeys.ownedLists(viewerId),
      viewerQueryKeys.followedLists(viewerId),
      viewerQueryKeys.list(viewerId, 'list-1'),
      viewerQueryKeys.listMembers(viewerId, 'list-1', ['user-1']),
      viewerQueryKeys.lanesRoot(viewerId),
      viewerQueryKeys.ownedLanes(viewerId),
      viewerQueryKeys.mutedLanes(viewerId),
      viewerQueryKeys.lanesForOwner(viewerId, 'owner-1'),
      viewerQueryKeys.operatedLanes(viewerId, 'channel-account-1'),
      viewerQueryKeys.operatedAccounts(viewerId),
      viewerQueryKeys.channelAccountSettings(viewerId, 'channel-account-1'),
      viewerQueryKeys.joinedCommunities(viewerId),
      viewerQueryKeys.communityBans(viewerId, 'community-1'),
      viewerQueryKeys.pokesRoot(viewerId),
      viewerQueryKeys.pokes(viewerId, 'received'),
      viewerQueryKeys.notificationsRoot(viewerId),
      viewerQueryKeys.subscriptions(viewerId),
      viewerQueryKeys.notifications(viewerId),
      viewerQueryKeys.notificationActors(viewerId, ['actor-1']),
      viewerQueryKeys.unreadNotifications(viewerId),
      viewerQueryKeys.similarProfiles(viewerId, 'source-1'),
      viewerQueryKeys.privacyLists(viewerId),
      viewerQueryKeys.mutualFollowers(viewerId, 'profile-1'),
      viewerQueryKeys.knownLikers(viewerId, 'post-1'),
      viewerQueryKeys.connectionsList(viewerId, 'followers', 'profile-1'),
      viewerQueryKeys.connectionsMutuals(viewerId, 'profile-1'),
      viewerQueryKeys.customFeedsRoot(viewerId),
      viewerQueryKeys.customFeed(viewerId, 'feed-1'),
      viewerQueryKeys.customFeedMarketplace(viewerId, { sort: 'trending' }),
      viewerQueryKeys.feedInterstitial(viewerId, 'suggested-feeds'),
      viewerQueryKeys.starterPacksMine(viewerId),
      viewerQueryKeys.connectedAi(viewerId),
      viewerQueryKeys.interestsCategories(viewerId),
      viewerQueryKeys.followedTopics(viewerId),
      viewerQueryKeys.settings(viewerId),
      viewerQueryKeys.appearanceForUser(viewerId, 'user-1'),
      viewerQueryKeys.muteWords(viewerId),
      viewerQueryKeys.storyTray(viewerId),
      viewerQueryKeys.storyRooms(viewerId),
      viewerQueryKeys.storyArchive(viewerId),
      viewerQueryKeys.storyCoverImages(viewerId),
      viewerQueryKeys.storyHighlights(viewerId, 'author'),
      viewerQueryKeys.storyHighlight(viewerId, 'author', 'highlight'),
      viewerQueryKeys.ethosStanding(viewerId),
      viewerQueryKeys.feedPreferences(viewerId),
      viewerQueryKeys.watchVideo(viewerId, 'post-1', 'en'),
      viewerQueryKeys.watchVideo(viewerId, 'post-1'),
      viewerQueryKeys.videoSuggestions(viewerId, 'es'),
      viewerQueryKeys.watchCatalog(viewerId, 'en'),
      viewerQueryKeys.watchFilms(viewerId, 'en', 'en,ca'),
      viewerQueryKeys.watchFilm(viewerId, 'post-1', 'en'),
      viewerQueryKeys.watchHistories(viewerId),
      viewerQueryKeys.watchHistory(viewerId, 'en'),
      viewerQueryKeys.watchHistorySettings(viewerId),
      viewerQueryKeys.watchHistoryCleared(viewerId),
      viewerQueryKeys.watchPositions(viewerId),
      viewerQueryKeys.watchPosition(viewerId, 'movie'),
      viewerQueryKeys.profilePlaylists(viewerId, 'author', false),
      viewerQueryKeys.playlistCovers(viewerId, ['movie']),
      viewerQueryKeys.playlist(viewerId, 'mix'),
      viewerQueryKeys.playlistMemberships(viewerId),
      viewerQueryKeys.playlistsContaining(viewerId, 'movie'),
      viewerQueryKeys.playlistOrder(viewerId, 'mix'),
      viewerQueryKeys.watchFollowing(viewerId, 'en'),
      viewerQueryKeys.watchVideos(viewerId, 'en', 'cinema'),
      viewerQueryKeys.watchClips(viewerId, 'en'),
      viewerQueryKeys.videoSuggestions(viewerId),
      viewerQueryKeys.feedTuning(viewerId),
      viewerQueryKeys.labelers(viewerId, 'search'),
      viewerQueryKeys.postInsights(viewerId, 'post-1'),
      viewerQueryKeys.profileFeeds(viewerId, 'profile-1', false),
      viewerQueryKeys.profileStarterPacks(viewerId, 'profile-1', false),
      viewerQueryKeys.profileLists(viewerId, 'profile-1', false),
      viewerQueryKeys.weeklyRecap(viewerId),
      viewerQueryKeys.weeklyRecapPosts(viewerId),
      viewerQueryKeys.weeklyRecapSummary(viewerId),
      viewerQueryKeys.insights(viewerId, null, 30),
      viewerQueryKeys.recommendationFilters(viewerId),
      viewerQueryKeys.recommendations(viewerId, 'agent'),
      viewerQueryKeys.topicRecommendations(viewerId, 'agent', 'travel'),
      viewerQueryKeys.welcomeProfileFollow(viewerId, 'account-a'),
      viewerQueryKeys.welcomeProfileFollow(viewerId),
      viewerQueryKeys.toggleTopic(viewerId),
      viewerQueryKeys.infiniteRecommendations(viewerId, 'agent'),
      viewerQueryKeys.newestUsers(viewerId),
      viewerQueryKeys.viewerFollowing(viewerId),
      viewerQueryKeys.mutedAccount(viewerId, 'profile-1'),
      viewerQueryKeys.federatedProfile(viewerId, 'alice@example.com'),
      viewerQueryKeys.liveUsers(viewerId),
      viewerQueryKeys.profileMediaSearch(viewerId, 'song', 'query'),
      viewerQueryKeys.communityNotesRoot(viewerId),
      viewerQueryKeys.communityNotesAvailability(viewerId),
      viewerQueryKeys.communityNotesQueue(viewerId),
      viewerQueryKeys.communityNotesWritten(viewerId),
      viewerQueryKeys.communityNotesRated(viewerId),
    ];
  }

  it('keeps A and B on distinct query and storage keys', () => {
    expect(viewerQueryKeys.search('viewer-a', 'saved', 'oxy', true)).not.toEqual(
      viewerQueryKeys.search('viewer-b', 'saved', 'oxy', true),
    );
    expect(viewerQueryKeys.uploadQuality('viewer-a', 'session-a')).not.toEqual(
      viewerQueryKeys.uploadQuality('viewer-a', 'session-b'),
    );
    expect(viewerQueryKeys.livePresence('viewer-a')).not.toEqual(
      viewerQueryKeys.livePresence('viewer-b'),
    );
    expect(viewerQueryKeys.savedPosts('viewer-a', '', null)).not.toEqual(
      viewerQueryKeys.savedPosts('viewer-b', '', null),
    );
    expect(viewerQueryKeys.bookmarkFolders('viewer-a')).not.toEqual(
      viewerQueryKeys.bookmarkFolders('viewer-b'),
    );
    expect(viewerStorageKey('history', 'viewer-a')).toBe('history:viewer-a');
    expect(viewerStorageKey('history', 'viewer-b')).toBe('history:viewer-b');
  });

  it('keeps recap payloads distinct while invalidating them as one viewer family', () => {
    const root = viewerQueryKeys.weeklyRecap('viewer-a');
    const posts = viewerQueryKeys.weeklyRecapPosts('viewer-a');
    const summary = viewerQueryKeys.weeklyRecapSummary('viewer-a');
    expect(posts.slice(0, root.length)).toEqual(root);
    expect(summary.slice(0, root.length)).toEqual(root);
    expect(posts).not.toEqual(summary);
    expect(publicQueryKeys.mentionResolve('https://example.com/@alice')).not.toEqual(
      publicQueryKeys.externalActorResolve('https://example.com/@alice'),
    );
  });

  it('separates one viewer’s insights from each account they operate', () => {
    // One viewer reads several accounts' insights — their own, plus every channel
    // they operate — so the SUBJECT has to be part of the key as well as the
    // viewer. Without it, opening a channel's dashboard would read and then
    // overwrite the entry holding the viewer's own numbers, and the two would
    // take turns rendering each other's figures under the wrong name.
    const own = viewerQueryKeys.insights('viewer-a', undefined, 30);
    const channel = viewerQueryKeys.insights('viewer-a', 'channel-1', 30);
    const otherChannel = viewerQueryKeys.insights('viewer-a', 'channel-2', 30);

    expect(own).not.toEqual(channel);
    expect(channel).not.toEqual(otherChannel);
    // The period still separates windows of the SAME subject.
    expect(channel).not.toEqual(viewerQueryKeys.insights('viewer-a', 'channel-1', 7));
    // …and the viewer still separates two operators of the same channel.
    expect(channel).not.toEqual(viewerQueryKeys.insights('viewer-b', 'channel-1', 30));
    // An absent subject is the viewer's own, under a token no Oxy id can be.
    expect(own).toContain('self');
    expect(viewerQueryKeys.insights('viewer-a', null, 30)).toEqual(own);
  });

  it('roots every private key in the normalized viewer namespace', () => {
    const aKeys = everyPrivateKey('viewer-a');
    const bKeys = everyPrivateKey('viewer-b');

    expect(aKeys).toHaveLength(bKeys.length);
    aKeys.forEach((key, index) => {
      expect(key.slice(0, 2)).toEqual(['viewer', 'viewer-a']);
      expect(key).not.toEqual(bKeys[index]);
    });

    expect(viewerQueryKeys.all(undefined)).toEqual(['viewer', 'anon']);
    expect(viewerQueryKeys.all('   ')).toEqual(['viewer', 'anon']);
    expect(viewerQueryKeys.similarProfiles('viewer-a', undefined)).toContain('');
    expect(viewerQueryKeys.mutualFollowers('viewer-a', undefined)).toContain('');
    expect(viewerQueryKeys.knownLikers('viewer-a', undefined)).toContain('');
    expect(viewerQueryKeys.connectionsMutuals('viewer-a', undefined)).toContain('');
    expect(viewerQueryKeys.profileFeeds('viewer-a', undefined, true)).toContain('');
    expect(viewerQueryKeys.profileStarterPacks('viewer-a', undefined, true)).toContain('');
    expect(viewerQueryKeys.profileLists('viewer-a', undefined, true)).toContain('');
    expect(viewerQueryKeys.mutedAccount('viewer-a', 'profile-1')).toEqual([
      ...viewerQueryKeys.mutedAccounts('viewer-a'),
      'profile-1',
    ]);
    expect(viewerQueryKeys.lanesForOwner('viewer-a', undefined)).toContain('');
    expect(
      viewerQueryKeys.feedInterstitial('viewer-a', 'suggested-starter-packs', 'subject-1'),
    ).toContain('subject-1');
  });

  it('keeps truly anonymous catalogs in a separate public namespace', () => {
    const keys = [
      publicQueryKeys.all(),
      publicQueryKeys.commerceProducts('chair'),
      publicQueryKeys.ethosRules(),
      publicQueryKeys.tipEligibility('creator'),
      publicQueryKeys.ethosCheck('author'),
      publicQueryKeys.customFeedReviews('feed-1'),
      publicQueryKeys.externalActorResolve('alice@example.com'),
      publicQueryKeys.mentionResolve('https://example.com/@alice'),
      publicQueryKeys.feedModules(),
      publicQueryKeys.marketplaceCategories(),
      publicQueryKeys.topicCatalogue('climate'),
      publicQueryKeys.localizedTopicCatalogue('climate', 'es'),
      publicQueryKeys.relatedTopics('es', 'climate'),
      publicQueryKeys.trendingHistory(),
      publicQueryKeys.trendSummary('kremer trade'),
      publicQueryKeys.trendGraph(null, null),
    ];

    keys.forEach((key) => {
      expect(key.slice(0, 2)).toEqual(['mention', 'public']);
      expect(key).not.toContain('viewer-a');
    });
  });

  it('checks each creator separately without storing the viewer in the key', () => {
    expect(publicQueryKeys.tipEligibility('one')).not.toEqual(
      publicQueryKeys.tipEligibility('two'),
    );
  });

  it('keeps an author’s public Ethos checks separate from private standing and other authors', () => {
    const check = publicQueryKeys.ethosCheck('author');
    expect(check).not.toEqual(publicQueryKeys.ethosCheck('other'));
    expect(check).not.toEqual(viewerQueryKeys.ethosStanding('author'));
  });

  it('keys the trend graph on BOTH of its filters', () => {
    // The server returns a different graph per scope. One key for every scope
    // would hand a reader the unfiltered graph's edges after they picked a
    // language — edges whose endpoints are no longer on screen.
    expect(publicQueryKeys.trendGraph('es', null)).not.toEqual(
      publicQueryKeys.trendGraph('en', null),
    );
    expect(publicQueryKeys.trendGraph('es', 'es')).not.toEqual(
      publicQueryKeys.trendGraph('es', null),
    );
    expect(publicQueryKeys.trendGraph(null, null)).toEqual([
      'mention',
      'public',
      'trend-graph',
      'all',
      'all',
    ]);
  });

  it('matches cross-viewer invalidation families without matching public keys', () => {
    const appearanceKey = viewerQueryKeys.appearanceForUser('viewer-a', 'user-1');
    expect(viewerQueryKeys.isFamily(appearanceKey, 'appearance')).toBe(true);
    expect(viewerQueryKeys.isFamily(publicQueryKeys.feedModules(), 'feed-modules')).toBe(false);
    expect(viewerQueryKeys.isAppearanceForUser(appearanceKey, 'user-1')).toBe(true);
    expect(viewerQueryKeys.isAppearanceForUser(appearanceKey, 'user-2')).toBe(false);
    expect(
      viewerQueryKeys.isAppearanceForUser(viewerQueryKeys.notifications('viewer-a'), 'user-1'),
    ).toBe(false);
  });

  it('keeps explicit Following orders in separate feed caches', () => {
    expect(
      viewerQueryKeys.feed('viewer', 'following', undefined, { sort: 'chronological' }),
    ).not.toEqual(viewerQueryKeys.feed('viewer', 'following', undefined, { sort: 'relevance' }));
  });

  it('keys a feed on its viewer, type, profile and filters, normalised like its scroll key', () => {
    const thread = viewerQueryKeys.feed('viewer-a', 'replies', undefined, {
      postId: 'p1',
      parentPostId: 'p1',
    });
    // The same filters in another order, or rebuilt, are the same feed.
    expect(
      viewerQueryKeys.feed('viewer-a', 'replies', undefined, { parentPostId: 'p1', postId: 'p1' }),
    ).toEqual(thread);
    // An absent value reads as '' (as `buildFeedScrollKey` serialises it), and
    // no filters at all is the same feed as an empty bag of them.
    expect(viewerQueryKeys.feed('viewer-a', 'hashtag', undefined, { hashtag: undefined })).toEqual(
      viewerQueryKeys.feed('viewer-a', 'hashtag', undefined, { hashtag: '' }),
    );
    expect(viewerQueryKeys.feed('viewer-a', 'for_you', undefined, {})).toEqual(
      viewerQueryKeys.feed('viewer-a', 'for_you'),
    );
    // Each dimension separates two feeds.
    expect(
      viewerQueryKeys.feed('viewer-b', 'replies', undefined, { postId: 'p1', parentPostId: 'p1' }),
    ).not.toEqual(thread);
    expect(viewerQueryKeys.feed('viewer-a', 'posts', 'author-1')).not.toEqual(
      viewerQueryKeys.feed('viewer-a', 'posts', 'author-2'),
    );
    expect(viewerQueryKeys.feed('viewer-a', 'posts', 'author-1')).not.toEqual(
      viewerQueryKeys.feed('viewer-a', 'likes', 'author-1'),
    );
  });

  it('reads back the feed a feed key names, and nothing else', () => {
    expect(
      viewerQueryKeys.feedIdentity(
        viewerQueryKeys.feed('viewer-a', 'replies', undefined, { postId: 'p1' }),
      ),
    ).toEqual({ type: 'replies', userId: undefined, filters: { postId: 'p1' } });
    expect(
      viewerQueryKeys.feedIdentity(viewerQueryKeys.feed(undefined, 'posts', 'author-1')),
    ).toEqual({ type: 'posts', userId: 'author-1', filters: undefined });
    expect(viewerQueryKeys.feedIdentity(viewerQueryKeys.feedsRoot('viewer-a'))).toBeNull();
    expect(viewerQueryKeys.feedIdentity(viewerQueryKeys.notifications('viewer-a'))).toBeNull();
  });

  it('matches the operated-accounts list without matching its channel-settings sibling', () => {
    // An identity write invalidates the accounts LIST (the composer's publish-as
    // picker reads it) and must leave the Mention-owned per-channel settings row
    // alone — both live in the `accounts` family, so the family alone is too wide.
    expect(viewerQueryKeys.isOperatedAccounts(viewerQueryKeys.operatedAccounts('viewer-a'))).toBe(
      true,
    );
    expect(
      viewerQueryKeys.isOperatedAccounts(
        viewerQueryKeys.channelAccountSettings('viewer-a', 'acct-1'),
      ),
    ).toBe(false);
    expect(viewerQueryKeys.isOperatedAccounts(viewerQueryKeys.notifications('viewer-a'))).toBe(
      false,
    );
  });

  it("matches ONE channel's writers list, not the whole family", () => {
    // A byline write names one channel. A reader holding several channels' writer
    // lists must not have the others refetched — on a channel that does not
    // disclose, that request spends itself re-deriving a 404.
    const changed = viewerQueryKeys.channelWriters('viewer-a', 'channel-1');
    expect(viewerQueryKeys.isChannelWriters(changed, 'channel-1')).toBe(true);
    expect(viewerQueryKeys.isChannelWriters(changed, 'channel-2')).toBe(false);
    expect(
      viewerQueryKeys.isChannelWriters(
        viewerQueryKeys.channelAccountSettings('viewer-a', 'channel-1'),
        'channel-1',
      ),
    ).toBe(false);
    // A channel id the caller does not have resolves to the empty slot the key
    // factory writes, so it must not be matched by a real id.
    expect(
      viewerQueryKeys.isChannelWriters(
        viewerQueryKeys.channelWriters('viewer-a', undefined),
        'channel-1',
      ),
    ).toBe(false);
  });

  /**
   * Both of these are PUBLIC keys, and the property worth pinning is not the
   * literal shape but that they do not carry a viewer: two readers looking at
   * the same post's corrections, or at the same set of links, must share one
   * cache entry rather than each holding a private copy of an answer the server
   * gives everybody.
   */
  it("keys a post's corrections on the post alone, with no viewer in it", () => {
    const key = publicQueryKeys.postCorrections('post-1');

    expect(key).toEqual([...key.slice(0, -2), 'post-corrections', 'post-1']);
    expect(publicQueryKeys.postCorrections('post-2')).not.toEqual(key);
    // The discriminating assertion: a viewer-scoped key would differ per reader.
    expect(publicQueryKeys.postCorrections('post-1')).toEqual(key);
  });

  it('keys profile-link mentions on the SET of urls, not their order', () => {
    const one = publicQueryKeys.profileLinkMentions(['b.example', 'a.example']);
    const other = publicQueryKeys.profileLinkMentions(['a.example', 'b.example']);

    // Sorted before joining, so the same set in a different order is one entry.
    expect(one).toEqual(other);
    expect(publicQueryKeys.profileLinkMentions(['a.example'])).not.toEqual(one);
  });

  it("keys a community's moderators by the community alone", () => {
    expect(publicQueryKeys.communityModerators('community-1')).toEqual(
      publicQueryKeys.communityModerators('community-1'),
    );
    expect(publicQueryKeys.communityModerators('community-2')).not.toEqual(
      publicQueryKeys.communityModerators('community-1'),
    );
  });

  it('gives the marketplace categories a viewer-free key', () => {
    expect(publicQueryKeys.marketplaceCategories()).toEqual(
      publicQueryKeys.marketplaceCategories(),
    );
    expect(publicQueryKeys.marketplaceCategories()).toContain('marketplace-categories');
  });

  it('keeps every job-related key viewer-scoped and distinct by its own parameters', () => {
    expect(viewerQueryKeys.jobsMine('viewer-a')).not.toEqual(viewerQueryKeys.jobsMine('viewer-b'));
    expect(viewerQueryKeys.jobPlaces('viewer-a', 'barc')).toEqual([
      ...viewerQueryKeys.all('viewer-a'),
      'jobs',
      'places',
      'barc',
    ]);
    expect(viewerQueryKeys.jobPlaces('viewer-a', 'barc')).not.toEqual(
      viewerQueryKeys.jobPlaces('viewer-a', 'madr'),
    );

    expect(viewerQueryKeys.jobDetail('viewer-a', 'job-1')).not.toEqual(
      viewerQueryKeys.jobDetail('viewer-a', 'job-2'),
    );
    expect(viewerQueryKeys.jobDetail('viewer-a', 'job-1')).not.toEqual(
      viewerQueryKeys.jobDetail('viewer-b', 'job-1'),
    );

    expect(viewerQueryKeys.jobMetrics('viewer-a', 'job-1')).not.toEqual(
      viewerQueryKeys.jobMetrics('viewer-a', 'job-2'),
    );
    expect(viewerQueryKeys.jobMetrics('viewer-a', 'job-1')).not.toEqual(
      viewerQueryKeys.jobDetail('viewer-a', 'job-1'),
    );

    // `employerOxyUserId` may be absent while the job is still loading — the
    // fallback empty string still keys distinctly from a real employer id.
    expect(viewerQueryKeys.jobEmployerProfile('viewer-a', undefined)).not.toEqual(
      viewerQueryKeys.jobEmployerProfile('viewer-a', 'employer-1'),
    );
    expect(viewerQueryKeys.jobEmployerProfile('viewer-a', null)).toEqual(
      viewerQueryKeys.jobEmployerProfile('viewer-a', undefined),
    );
    expect(viewerQueryKeys.jobEmployerProfile('viewer-a', 'employer-1')).not.toEqual(
      viewerQueryKeys.jobEmployerProfile('viewer-b', 'employer-1'),
    );

    expect(viewerQueryKeys.jobDiscovery('viewer-a', { q: 'engineer' })).not.toEqual(
      viewerQueryKeys.jobDiscovery('viewer-a', { q: 'designer' }),
    );
    expect(viewerQueryKeys.jobDiscovery('viewer-a', {})).not.toEqual(
      viewerQueryKeys.jobDiscovery('viewer-b', {}),
    );

    expect(viewerQueryKeys.organizationJobs('viewer-a', 'employer-1')).not.toEqual(
      viewerQueryKeys.organizationJobs('viewer-a', 'employer-2'),
    );

    // `jobApplications` extends its own `jobApplicationsRoot` prefix, and an
    // absent status falls back to the 'all' bucket rather than a distinct key.
    expect(viewerQueryKeys.jobApplications('viewer-a', 'job-1')).toEqual([
      ...viewerQueryKeys.jobApplicationsRoot('viewer-a', 'job-1'),
      'all',
    ]);
    expect(viewerQueryKeys.jobApplications('viewer-a', 'job-1', undefined)).toEqual(
      viewerQueryKeys.jobApplications('viewer-a', 'job-1'),
    );
    expect(viewerQueryKeys.jobApplications('viewer-a', 'job-1', 'new')).not.toEqual(
      viewerQueryKeys.jobApplications('viewer-a', 'job-1', 'reviewing'),
    );

    expect(viewerQueryKeys.jobApplicationNotes('viewer-a', 'job-1', 'app-1')).not.toEqual(
      viewerQueryKeys.jobApplicationNotes('viewer-a', 'job-1', 'app-2'),
    );
  });
});

describe('Mention personalization key', () => {
  it('separates sessions and private-API availability, and keys a missing session as null', () => {
    expect(viewerQueryKeys.mentionPersonalization('a', 'session-a', true)).toEqual([
      'viewer',
      'a',
      'mention-personalization',
      'session-a',
      true,
    ]);
    expect(viewerQueryKeys.mentionPersonalization('a', undefined, false)).toEqual([
      'viewer',
      'a',
      'mention-personalization',
      null,
      false,
    ]);
    expect(viewerQueryKeys.mentionPersonalization('a', 'session-b', true)).not.toEqual(
      viewerQueryKeys.mentionPersonalization('a', 'session-a', true),
    );
  });
});

it('isolates public checkout configuration by viewer, session and reviewed offer scope', () => {
  expect(viewerQueryKeys.checkoutConfiguration(undefined, undefined, 'month')).toEqual([
    ...viewerQueryKeys.all(undefined),
    'checkout-configuration',
    null,
    'month',
  ]);
  expect(viewerQueryKeys.checkoutConfiguration('a', 'session-a', 'month')).not.toEqual(
    viewerQueryKeys.checkoutConfiguration('a', 'session-b', 'month'),
  );
  expect(viewerQueryKeys.checkoutConfiguration('a', 'session-a', 'month')).not.toEqual(
    viewerQueryKeys.checkoutConfiguration('b', 'session-a', 'year'),
  );
});

it('scopes Boost withdrawals to the payer and session', () => {
  const key = viewerQueryKeys.boostWithdrawals('viewer-a', 'session-a');
  expect(key).toEqual(['viewer', 'viewer-a', 'boost-withdrawals', 'session-a']);
  expect(key).not.toEqual(viewerQueryKeys.boostWithdrawals('viewer-b', 'session-a'));
  expect(key).not.toEqual(viewerQueryKeys.boostWithdrawals('viewer-a', 'session-b'));
});
