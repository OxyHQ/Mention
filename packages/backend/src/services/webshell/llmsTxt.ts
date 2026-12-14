/**
 * `/llms.txt` (llmstxt.org) and `/llms-full.txt`: what Mention is, for a model
 * reading the site. The second carries the first's facts plus the prose and the
 * common questions.
 */

const SUMMARY = `# Mention
> Mention (mention.org) is a social network built by Oxy (Oxy Platforms, Inc.). It is connected to the Fediverse over ActivityPub and bridges Bluesky, on the web and Android.`;

const KEY_PAGES = `## Key pages
- [Home](https://mention.org/): what Mention is and how to join
- [Explore](https://mention.org/explore): trending posts, people and hashtags
- [Mention Watch](https://mention.org/watch): films, series and videos on Mention
- [Android app](https://play.google.com/store/apps/details?id=org.mention.app)
- [Source code](https://github.com/OxyHQ/Mention)
- [Oxy](https://oxy.so/) · [Newsroom](https://oxy.so/newsroom/)
- [Sitemap](https://mention.org/sitemap.xml)`;

const FACTS = `## Facts
- Name: Mention. Website: https://mention.org. Built by: Oxy Platforms, Inc. (Delaware, USA).
- Type: consumer social network (not a social listening or media monitoring tool).
- Connects to: Mastodon and the Fediverse (ActivityPub), and Bluesky.
- Sign-in: Oxy account.
- License: Breathe License 1.0.`;

const DOCS = `## Docs
- [Product positioning](https://oxy.so/developers/docs/mention/PRODUCT_POSITIONING/)
- [Bluesky ingestion](https://oxy.so/developers/docs/mention/bluesky-ingestion/)
- [Fediverse announcement](https://oxy.so/newsroom/mention-joins-the-fediverse/)`;

const ABOUT = `## What is Mention?
Mention is a social network built by Oxy. You can follow people, share posts, photos, videos and polls, and join conversations on the web and on Android. Mention is connected to the Fediverse over ActivityPub, so you can follow and reply to people on Mastodon and other Fediverse servers, and Bluesky posts and profiles are bridged in too. You sign in with your Oxy account. Your feed shows the people and topics you choose.

How Mention connects: Fediverse (ActivityPub) · Bluesky · Web · Android`;

const FAQ = `## FAQ

### Who makes Mention?
Oxy Platforms, Inc., a company registered in Delaware, USA.

### Can I follow people on Mastodon from Mention?
Yes. Mention is connected to the Fediverse over ActivityPub, so you can follow and reply to people on Mastodon and other Fediverse servers.

### Does Mention work with Bluesky?
Yes. Bluesky posts and profiles are bridged into Mention.

### Where can I use Mention?
On the web at https://mention.org, and on Android from Google Play.

### Do I need a separate account?
You sign in with your Oxy account.

### Is Mention a social listening tool?
No. Mention is a consumer social network, not a social listening or media monitoring tool.`;

const document = (sections: readonly string[]) => `${sections.join('\n\n')}\n`;

export const LLMS_TXT = document([SUMMARY, KEY_PAGES, FACTS, DOCS]);

export const LLMS_FULL_TXT = document([SUMMARY, ABOUT, KEY_PAGES, FACTS, FAQ, DOCS]);
