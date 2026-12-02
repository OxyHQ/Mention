import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { isActivityPubAccept } from '../../../connectors/activitypub/constants';
import { instanceActorPageRedirect } from '../../../connectors/activitypub/routes/instanceActorPage';

const HOME = 'https://mention.org/';

/**
 * The engine stand-in: answers the actor document to ActivityPub and sends a
 * page request to `/@<username>`, as `createActorRouter` does.
 */
function appWith(federationEnabled = true) {
  const app = express();
  app.get(
    '/ap/users/:username',
    instanceActorPageRedirect({
      federationEnabled,
      wantsActivityPub: isActivityPubAccept,
      homeUrl: HOME,
    }),
  );
  app.get('/ap/users/:username', (req, res) => {
    if (!isActivityPubAccept(req.headers.accept)) {
      res.redirect(`https://mention.earth/@${req.params.username}`);
      return;
    }
    res.type('application/activity+json').json({ id: `actor:${req.params.username}` });
  });
  return app;
}

describe('instance actor page requests', () => {
  it('sends a HEAD with no Accept (Mastodon accounts cull) to the home page, not /@instance', async () => {
    const res = await request(appWith()).head('/ap/users/instance');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(HOME);
    expect(res.headers.vary).toMatch(/Accept/);
  });

  it('sends a browser GET of the instance actor, in any case, to the home page', async () => {
    for (const name of ['instance', 'Instance']) {
      const res = await request(appWith()).get(`/ap/users/${name}`).set('Accept', 'text/html');
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(HOME);
    }
  });

  it('leaves ActivityPub requests for the instance actor to the engine', async () => {
    for (const accept of [
      'application/activity+json',
      'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
    ]) {
      const res = await request(appWith()).get('/ap/users/instance').set('Accept', accept);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ id: 'actor:instance' });
    }
  });

  it('leaves every other actor, and a disabled federation, to the engine', async () => {
    const person = await request(appWith()).head('/ap/users/alice');
    expect(person.status).toBe(302);
    expect(person.headers.location).toBe('https://mention.earth/@alice');

    const off = await request(appWith(false)).head('/ap/users/instance');
    expect(off.headers.location).toBe('https://mention.earth/@instance');
  });
});
