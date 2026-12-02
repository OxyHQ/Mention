# Paid Boost is disabled

Paid Boost was designed to let people pay to give a post more reach in ranked feeds.
Mention treats paid placement of promotional content as advertising under
[Digital Services Act Article 3(r)](https://eur-lex.europa.eu/eli/reg/2022/2065/oj/eng).
Paid Boost is disabled to honor the no-ads promise in Mention Terms §5.3.

The former promotion endpoints return `404` before required authentication:

- `GET /posts/:id/boost`
- `POST /posts/:id/boost/contributions`
- `DELETE /posts/boost/contributions/:id`

Mention has no runtime paths for funding pots, adding paid candidates to feeds, applying
paid ranking lift, or recording paid impressions. There is no environment variable or
runtime configuration that enables Paid Boost.

The historical `post_promotions`, `post_promotion_impressions`, and `post_boost_*` schemas,
migrations, and applicable account and channel deletion handling remain for existing data.
Legacy Boost URLs and MCP tool names for reposting still refer to free reposts.
