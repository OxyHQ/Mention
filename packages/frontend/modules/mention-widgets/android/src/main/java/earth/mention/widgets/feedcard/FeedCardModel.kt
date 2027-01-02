package earth.mention.widgets.feedcard

import org.json.JSONArray
import org.json.JSONObject

/**
 * The trending-posts widget's DATA RULES — reading `GET /feed/mtn?descriptor=explore`
 * into the handful of fields a card draws, and back out of the store again.
 *
 * Two of the rules in here are decisions about content rather than about parsing, and
 * both were taken against the real explore feed rather than against the type
 * definitions:
 *
 *  - [chooseDisplayText] — the post text and its link preview's title are usually the
 *    SAME sentence, so showing both spends half the card repeating itself.
 *  - [chooseImageUrl] — the media slot prefers real attached media, falls back to the
 *    preview's image, and collapses when there is neither.
 *
 * Everything here is pure, so all of it is unit-tested on a plain JVM. The
 * distribution it is written against, measured over 30 consecutive explore posts:
 * 20% carried `attachments.media`, 57% carried `documents`, text ran from 0 to
 * 1708 characters, and one post had no text at all.
 */

/** One post, as the widget draws it. */
internal data class WidgetPost(
    /** Mention post id — the deep-link target, `/p/<id>`. */
    val id: String,
    /**
     * The card's emphasised text, ALREADY CHOSEN between the post body and its link
     * preview's title by [chooseDisplayText], and capped at
     * [MAX_STORED_TEXT_CHARS].
     *
     * May be EMPTY: a post whose whole body was a bare URL with an image has nothing
     * to say in words, and that is a post worth showing on its picture. The layout
     * treats empty as "draw no text", never as an error.
     */
    val text: String,
    /**
     * Absolute URL of the card's image, or `null` for a post with neither media nor a
     * preview image — a third of the feed. `null` collapses the slot with no gap; it
     * is not a missing-image state.
     */
    val imageUrl: String?,
    /**
     * The image's alt text when its author wrote one, for TalkBack. `null` is the
     * common case and means the image is announced generically.
     */
    val imageAlt: String?,
    /** Author's display name. Never blank — a post whose author has none is dropped. */
    val authorName: String,
    /**
     * Author's handle WITHOUT the leading `@`, e.g. `verge@mastodon.social`.
     *
     * EMPTY where hydration could not resolve the author (the backend's degraded
     * author summary carries an empty username on purpose, so that a raw user id can
     * never be rendered as a handle). Empty means the byline shows the name alone.
     */
    val authorHandle: String,
    /**
     * Author's avatar: a bare Oxy file id, or an absolute URL for a federated actor
     * whose picture was never re-hosted. `null` where the author has no picture.
     * Resolved to a URL by `oxyFileUrl`.
     */
    val authorAvatar: String?,
    /** Original hydrated DTO used to seed the app when this card is opened. */
    val hydratedJson: String? = null,
    /** The money behind a post a Boost is funding, or `null` for every other post. */
    val boost: WidgetBoost? = null,
)

/**
 * What is left of the money paid to boost a post.
 *
 * Showing it IS the paid disclosure, on this card as on the app's Boost button, so a card
 * that carries one always draws it.
 */
internal data class WidgetBoost(val amount: Double, val currency: String)

/**
 * Longest text kept in the store.
 *
 * Derived, not chosen: it is the largest per-breakpoint budget any card can draw
 * ([LARGEST_TEXT_BUDGET_CHARS]), so storing more would be storing characters no size
 * can ever show. The feed's longest observed post is 1708 characters, which is several
 * times this — the cap is doing real work on every fetch, not guarding an edge case.
 */
internal val MAX_STORED_TEXT_CHARS = LARGEST_TEXT_BUDGET_CHARS

/**
 * Posts held in the store, and therefore the number of position pips.
 *
 * The widget shows ONE post at a time and rotates, so this is the length of the
 * rotation rather than an amount of content to draw. Five is a rotation a reader can
 * place themselves in from the pips at a glance, and five pips fit on the byline row
 * at the narrowest size the widget offers.
 */
internal const val ROTATION_LENGTH = 5

/**
 * How many posts the widget ASKS the feed for, against the [ROTATION_LENGTH] it keeps.
 *
 * Thirty rather than five because the choice of which five to keep is made here and needs
 * something to choose from: the feed carries a picture on roughly a fifth of its posts, so
 * a page of five usually contains none, and the card's background is the picture. Thirty is
 * the feed's own default page size, so it costs no extra work server-side.
 *
 * The response is larger — about 146KB for thirty posts against 26KB for five — and that is
 * paid once per fetch, in a worker, and never stored: [encodePosts] re-encodes the six
 * fields a card actually draws.
 */
internal const val FEED_PAGE_LENGTH = 30

private const val FIELD_DATA = "data"
private const val FIELD_ITEMS = "items"
private const val FIELD_ID = "id"
private const val FIELD_CONTENT = "content"
private const val FIELD_TEXT = "text"
private const val FIELD_ATTACHMENTS = "attachments"
private const val FIELD_MEDIA = "media"
private const val FIELD_LINK_PREVIEWS = "documents"
private const val FIELD_TITLE = "title"
private const val FIELD_IMAGE = "image"
private const val FIELD_THUMB_URL = "thumbUrl"
private const val FIELD_URL = "url"
private const val FIELD_ALT = "alt"
private const val FIELD_USER = "user"
private const val FIELD_NAME = "name"
private const val FIELD_DISPLAY_NAME = "displayName"
private const val FIELD_USERNAME = "username"
private const val FIELD_AVATAR = "avatar"
private const val FIELD_HYDRATED = "hydrated"
private const val FIELD_PAID_PROMOTION = "paidPromotion"
private const val FIELD_PROMOTION_BALANCE = "promotionBalance"
private const val FIELD_AMOUNT = "amount"
private const val FIELD_CURRENCY = "currency"
private const val FIELD_BOOST_AMOUNT = "boostAmount"
private const val FIELD_BOOST_CURRENCY = "boostCurrency"

/**
 * Read `GET /feed/mtn?descriptor=explore`.
 *
 * The posts are taken from `data.items`, the response's own flattened post list,
 * rather than walked out of `data.slices[].items[].post`. Both carry the same posts in
 * the same order — verified against the live feed, 30 posts either way with matching
 * ids — and the flat one is a field the widget can read without knowing anything about
 * thread slicing.
 *
 * A post is DROPPED when it has no id or no author display name, because both are
 * load-bearing: the id is the deep-link target, and a card whose byline cannot name
 * anyone is a card that could be attributed to anyone. Nothing else drops a post — in
 * particular a post with no text and no image is kept, since the byline and the brand
 * row still make it a legible card, and silently skipping posts would make the pips
 * lie about the rotation.
 *
 * Throws [org.json.JSONException] when the body is not the documented shape; the
 * caller answers for that by keeping whatever it already had.
 */
internal fun parseFeedResponse(
    body: String,
    limit: Int = ROTATION_LENGTH,
    retainHydrated: Boolean = false,
): List<WidgetPost> {
    val items = JSONObject(body).getJSONObject(FIELD_DATA).getJSONArray(FIELD_ITEMS)
    val parsed = buildList(items.length()) {
        for (index in 0 until items.length()) {
            val post = items.optJSONObject(index) ?: continue
            add(readPost(post, retainHydrated) ?: continue)
        }
    }
    return preferPostsWithPictures(parsed, limit)
}

/**
 * Read the page the RUNNING APP handed over — `MentionWidgets.publish*Feed` in JS.
 *
 * The same posts as [parseFeedResponse], through a different door and in a flatter shape:
 * JS sends the card fields plus, only for the private Following rotation, the hydrated DTO
 * that makes a card tap instant. Explore leaves that field empty. The field NAMES are
 * deliberately the ones this file already uses, so there is
 * one vocabulary for the wire shape, the handoff shape and the store shape rather than
 * three.
 *
 * Everything after the shape is identical — [buildWidgetPost] applies the same rules and
 * the same drops, and [preferPostsWithPictures] makes the same choice — so a rotation the
 * app hands over is indistinguishable from one the worker fetched. That is the point: the
 * app is saving the widget a REQUEST, not giving it a second kind of content.
 *
 * Throws [org.json.JSONException] when the body is not an array; the caller answers for
 * that by keeping whatever it already had.
 */
internal fun parseHandoffPosts(body: String, limit: Int = ROTATION_LENGTH): List<WidgetPost> {
    val items = JSONArray(body)
    val parsed = buildList(items.length()) {
        for (index in 0 until items.length()) {
            val item = items.optJSONObject(index) ?: continue
            add(
                buildWidgetPost(
                    id = item.optString(FIELD_ID),
                    postText = item.optString(FIELD_TEXT),
                    previewTitle = item.optString(FIELD_TITLE),
                    mediaThumbUrl = item.optString(FIELD_THUMB_URL),
                    mediaUrl = item.optString(FIELD_URL),
                    previewImageUrl = item.optString(FIELD_IMAGE),
                    imageAlt = item.optString(FIELD_ALT),
                    authorName = item.optString(FIELD_NAME),
                    authorHandle = item.optString(FIELD_USERNAME),
                    authorAvatar = item.optString(FIELD_AVATAR),
                    hydratedJson = item.optString(FIELD_HYDRATED).ifEmpty { null },
                    boostAmount = item.optString(FIELD_BOOST_AMOUNT),
                    boostCurrency = item.optString(FIELD_BOOST_CURRENCY),
                ) ?: continue,
            )
        }
    }
    return preferPostsWithPictures(parsed, limit)
}

/**
 * Up to [limit] posts, taking the ones that HAVE a picture first.
 *
 * The picture is the card's whole background now, so a rotation of five text-only posts is
 * five cards of flat colour — which is what the widget was showing, and it was not a bug in
 * the parser. It was arithmetic: the feed carries a picture on roughly a fifth of its posts,
 * so asking for exactly five and taking them in order usually yields none at all.
 *
 * Worse, that fraction MOVES. Link previews are resolved asynchronously through Oxy's cache
 * and the feed never blocks on them, so the same request answers with previews at one moment
 * and without them a minute later — measured, alternating calls, the count went from four in
 * eight posts to zero across every query. Attached media is stable; previews are not. Taking
 * the first five means the rotation's look depends on cache warmth at the instant of a fetch.
 *
 * So the widget asks the feed for MANY posts (see the callers' `limit=` query) and chooses
 * from them here. Order is preserved inside each group, so the rotation still reads
 * newest-first; picture-bearing posts simply come before text-only ones.
 *
 * It does NOT drop text-only posts: they fill the rotation whenever there are not enough
 * pictures, which is the common case for a quiet following feed. A rotation shorter than
 * [ROTATION_LENGTH] would be the wrong trade — a card that says nothing is worse than a card
 * with no picture.
 */
internal fun preferPostsWithPictures(posts: List<WidgetPost>, limit: Int): List<WidgetPost> {
    if (limit <= 0) return emptyList()
    val (withPicture, withoutPicture) = posts.partition { it.imageUrl != null }
    return (withPicture + withoutPicture).take(limit)
}

private fun readPost(post: JSONObject, retainHydrated: Boolean): WidgetPost? {
    val user = post.optJSONObject(FIELD_USER) ?: return null
    val firstPreview = post.optJSONArray(FIELD_LINK_PREVIEWS)?.optJSONObject(0)
    val firstMedia = post.optJSONObject(FIELD_ATTACHMENTS)?.optJSONArray(FIELD_MEDIA)?.optJSONObject(0)
    // A balance alone is not a Boost: the feed can quote one on a post nobody has funded.
    val boostBalance = post.optJSONObject(FIELD_PAID_PROMOTION)
        ?.let { post.optJSONObject(FIELD_PROMOTION_BALANCE) }

    return buildWidgetPost(
        id = post.optString(FIELD_ID),
        postText = post.optJSONObject(FIELD_CONTENT)?.optString(FIELD_TEXT).orEmpty(),
        previewTitle = firstPreview?.optString(FIELD_TITLE).orEmpty(),
        mediaThumbUrl = firstMedia?.optString(FIELD_THUMB_URL).orEmpty(),
        mediaUrl = firstMedia?.optString(FIELD_URL).orEmpty(),
        previewImageUrl = firstPreview?.optString(FIELD_IMAGE).orEmpty(),
        imageAlt = firstMedia?.optString(FIELD_ALT).orEmpty(),
        authorName = user.optJSONObject(FIELD_NAME)?.optString(FIELD_DISPLAY_NAME).orEmpty(),
        authorHandle = user.optString(FIELD_USERNAME),
        authorAvatar = user.optString(FIELD_AVATAR),
        hydratedJson = if (retainHydrated) post.toString() else null,
        boostAmount = boostBalance?.optString(FIELD_AMOUNT).orEmpty(),
        boostCurrency = boostBalance?.optString(FIELD_CURRENCY).orEmpty(),
    )
}

/**
 * THE CARD'S CONTENT RULES, applied to one post's raw strings — every decision about what a
 * card shows, in one place, with nothing above it but where the strings came from.
 *
 * It is separated from [readPost] because there are now TWO places a post arrives from and
 * only one of them is the feed's own JSON: the refresh worker parses
 * `GET /feed/mtn?...` (above), and the running app hands over the page it already
 * downloaded (`FeedHandoff.kt`). Those differ in the SHAPE they read — nested wire objects
 * against the flat projection JS sends — and in nothing else. Keeping the rules here means
 * the two paths cannot drift into showing different things: a post handed over by the app
 * draws exactly as it would have drawn had the worker fetched it.
 *
 * Every argument is a plain string, empty for absent, so neither caller has to decide what
 * "missing" means — that decision is made once, here.
 *
 * A post is DROPPED (`null`) for a missing id or a missing author name, because both are
 * load-bearing: the id is the deep-link target, and a card whose byline cannot name anyone
 * is a card that could be attributed to anyone. Nothing else drops a post.
 */
internal fun buildWidgetPost(
    id: String,
    postText: String,
    previewTitle: String,
    mediaThumbUrl: String,
    mediaUrl: String,
    previewImageUrl: String,
    imageAlt: String,
    authorName: String,
    authorHandle: String,
    authorAvatar: String,
    hydratedJson: String? = null,
    boostAmount: String = "",
    boostCurrency: String = "",
): WidgetPost? {
    val postId = id.trim()
    if (postId.isEmpty()) return null

    val name = authorName.trim()
    if (name.isEmpty()) return null

    return WidgetPost(
        id = postId,
        text = chooseDisplayText(postText = postText, previewTitle = previewTitle),
        imageUrl = chooseImageUrl(
            mediaThumbUrl = mediaThumbUrl,
            mediaUrl = mediaUrl,
            previewImageUrl = previewImageUrl,
        ),
        imageAlt = imageAlt.trim().ifEmpty { null },
        authorName = name,
        // Normalized to bare here so nothing downstream has to know that a federated
        // username arrives as `user@host` while the byline renders `@user@host`.
        authorHandle = authorHandle.trim().removePrefix("@"),
        authorAvatar = authorAvatar.trim().ifEmpty { null },
        hydratedJson = hydratedJson,
        boost = readBoost(boostAmount, boostCurrency),
    )
}

/** The Boost these raw strings describe, or `null` when they do not describe one. */
private fun readBoost(amount: String, currency: String): WidgetBoost? {
    val value = amount.toDoubleOrNull() ?: return null
    if (currency.isEmpty()) return null
    return WidgetBoost(amount = value, currency = currency)
}

/**
 * Which string the card leads with: the link preview's title, or the post's own text.
 *
 * The PREVIEW TITLE WINS, and that is a finding from the feed rather than a
 * preference. In more than half of explore's posts the body is the article's headline
 * with its URL glued on the end — "Microsoft confirms Copilot 'super app' coming this
 * year https://www.theverge.com/…" against a preview titled "Microsoft confirms
 * Copilot 'super app' coming this year". Drawing both stacks the same sentence twice
 * and spends the card's best space on a URL; drawing the title alone is the same
 * information without the machinery.
 *
 * It falls back to the post text whenever the title cannot carry the card — no
 * preview, a preview the server resolved without a title, or a title that is nothing
 * but whitespace. Both being empty is a legitimate post (a bare URL with an image),
 * and returns empty.
 */
internal fun chooseDisplayText(postText: String, previewTitle: String): String {
    val title = previewTitle.trim()
    val text = postText.trim()
    val chosen = title.ifEmpty { text }
    return chosen.take(MAX_STORED_TEXT_CHARS)
}

/**
 * The card's image, preferring the smallest URL that is actually an image of the post.
 *
 * The chain is media thumbnail → media original → preview image → nothing:
 *
 *  - ATTACHED MEDIA FIRST, because it is the post's own picture. `thumbUrl` before
 *    `url` since both are absolute and server-resolved (`MediaItem` in
 *    packages/shared-types/src/post.ts: "Backends populate this so the frontend never
 *    computes URLs from `id`"), and the thumbnail is the variant sized for a slot this
 *    small. Nothing here is ever built out of `id` — for a federated post that field
 *    holds the ORIGINAL remote URL, which would fetch a third-party server directly
 *    from the device and bypass our proxy.
 *  - THE PREVIEW IMAGE SECOND. It is an illustration of the link rather than of the
 *    post, which is why it does not outrank real media, but on a link post it is the
 *    only picture there is — and link posts are the majority of the feed.
 *  - `null` LAST, for the third of the feed that is plain text. The slot is not drawn
 *    at all in that case: an empty frame or a placeholder would make a perfectly
 *    ordinary text post look like a failed image load.
 */
internal fun chooseImageUrl(
    mediaThumbUrl: String,
    mediaUrl: String,
    previewImageUrl: String,
): String? = sequenceOf(mediaThumbUrl, mediaUrl, previewImageUrl)
    .map { it.trim() }
    .firstOrNull { it.isNotEmpty() }

/**
 * Store shape for the rotation.
 *
 * Re-encoded rather than storing the response: this is what survives a process death
 * and a reboot. Only the five selected Following posts retain their hydrated DTO for
 * navigation; Explore stores just the card fields. Storing the DECIDED text and image means the
 * two content rules above run once per fetch instead of on every redraw.
 */
internal fun encodePosts(posts: List<WidgetPost>): String {
    val array = JSONArray()
    posts.forEach { post ->
        array.put(
            JSONObject()
                .put(FIELD_ID, post.id)
                .put(FIELD_TEXT, post.text)
                // The three nullable fields are written as EMPTY STRINGS rather than as
                // JSON nulls, and read back through `ifEmpty { null }`. `JSONObject.put`
                // with a null value removes the key instead of storing one, and
                // `optString` has its own opinion about `JSONObject.NULL` — writing "" is
                // the one encoding whose round trip does not depend on either.
                .put(FIELD_URL, post.imageUrl.orEmpty())
                .put(FIELD_ALT, post.imageAlt.orEmpty())
                .put(FIELD_NAME, post.authorName)
                .put(FIELD_USERNAME, post.authorHandle)
                .put(FIELD_AVATAR, post.authorAvatar.orEmpty())
                .put(FIELD_HYDRATED, post.hydratedJson.orEmpty())
                .put(FIELD_BOOST_AMOUNT, post.boost?.amount?.toString().orEmpty())
                .put(FIELD_BOOST_CURRENCY, post.boost?.currency.orEmpty()),
        )
    }
    return array.toString()
}

/**
 * Read back what [encodePosts] wrote.
 *
 * An unreadable blob — an older encoding, a truncated write — decodes to EMPTY rather
 * than throwing. The widget then shows its first-run state and the next refresh
 * replaces it, which is a better outcome than an exception inside a composition the
 * launcher is waiting on.
 */
internal fun decodePosts(stored: String?): List<WidgetPost> {
    if (stored.isNullOrEmpty()) return emptyList()
    val array = runCatching { JSONArray(stored) }.getOrNull() ?: return emptyList()
    return buildList(array.length()) {
        for (index in 0 until array.length()) {
            val item = array.optJSONObject(index) ?: continue
            val id = item.optString(FIELD_ID)
            val authorName = item.optString(FIELD_NAME)
            if (id.isEmpty() || authorName.isEmpty()) continue
            add(
                WidgetPost(
                    id = id,
                    text = item.optString(FIELD_TEXT),
                    imageUrl = item.optString(FIELD_URL).ifEmpty { null },
                    imageAlt = item.optString(FIELD_ALT).ifEmpty { null },
                    authorName = authorName,
                    authorHandle = item.optString(FIELD_USERNAME),
                    authorAvatar = item.optString(FIELD_AVATAR).ifEmpty { null },
                    hydratedJson = item.optString(FIELD_HYDRATED).ifEmpty { null },
                    boost = readBoost(
                        amount = item.optString(FIELD_BOOST_AMOUNT),
                        currency = item.optString(FIELD_BOOST_CURRENCY),
                    ),
                ),
            )
        }
    }
}

/**
 * Which post the card shows, given the stored rotation position.
 *
 * The modulo is what makes the stored index safe to advance forever and safe to read
 * after the rotation has SHRUNK — a fetch that returned three posts where the last one
 * returned five leaves an index pointing past the end, and a widget must not crash on
 * the home screen over an off-by-one. Returns `null` only for an empty rotation, which
 * is the first-run state.
 */
internal fun postAt(posts: List<WidgetPost>, index: Int): WidgetPost? {
    if (posts.isEmpty()) return null
    return posts[normalizeRotationIndex(index, posts.size)]
}

/**
 * The stored index brought into `0 until size`.
 *
 * `rem` alone is not enough: Kotlin's `%` keeps the sign of the left operand, so a
 * negative index — an `Int` that has wrapped after years of advancing, or a corrupted
 * preference — would produce a negative position and an index-out-of-bounds.
 */
internal fun normalizeRotationIndex(index: Int, size: Int): Int {
    if (size <= 0) return 0
    val remainder = index % size
    return if (remainder < 0) remainder + size else remainder
}

/**
 * The next rotation position.
 *
 * Normalised BEFORE the increment, so the stored value stays inside `0 until size`
 * forever and can never approach `Int.MAX_VALUE` — a widget that has been on a home
 * screen for years advances this every fifteen minutes.
 */
internal fun nextRotationIndex(index: Int, size: Int): Int {
    if (size <= 0) return 0
    return (normalizeRotationIndex(index, size) + 1) % size
}
