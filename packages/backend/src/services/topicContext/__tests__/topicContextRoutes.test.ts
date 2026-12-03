import { describe, expect, it } from 'bun:test';
import express from 'express';
import request from 'supertest';
import { createTopicContextRouter } from '../../../routes/topicContext.routes';
import { createTopicContext } from '../topicContext';
import { exampleTopic, snapshotsOf } from '../../../__tests__/helpers/topicContextFixtures';

const reports = {
  read: async () => [
    { title: 'One', url: 'https://example.org/1', publishedAt: null, sourceName: 'Example' },
  ],
};

function app(enabled: boolean) {
  const server = express();
  server.use(
    '/topic-context',
    createTopicContextRouter({
      context: createTopicContext({
        topics: [exampleTopic({ enabled })],
        snapshots: snapshotsOf(null),
      }),
      reports,
    }),
  );
  return server;
}

describe('GET /topic-context', () => {
  it('returns the matching topic with a short public cache lifetime', async () => {
    const response = await request(app(true)).get(
      '/topic-context?surface=search&query=example-term&locale=es',
    );
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toContain('public');
    expect(response.body.topics).toHaveLength(1);
    expect(response.body.topics[0].body).toBe('Texto de ejemplo.');
  });

  it('matches a hashtag page', async () => {
    const response = await request(app(true)).get(
      '/topic-context?surface=hashtag&hashtag=%23exampletag',
    );
    expect(response.body.topics).toHaveLength(1);
  });

  it('returns nothing, successfully, while the topic is off', async () => {
    const response = await request(app(false)).get(
      '/topic-context?surface=search&query=example-term',
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ topics: [] });
  });

  it('returns nothing for a query that does not match', async () => {
    const response = await request(app(true)).get('/topic-context?surface=search&query=other');
    expect(response.body).toEqual({ topics: [] });
  });

  it('refuses a missing or unknown surface', async () => {
    expect((await request(app(true)).get('/topic-context?query=example-term')).status).toBe(400);
    expect((await request(app(true)).get('/topic-context?surface=nope')).status).toBe(400);
  });

  it('refuses over-long input and treats array parameters as absent', async () => {
    const long = 'a'.repeat(201);
    expect(
      (await request(app(true)).get(`/topic-context?surface=search&query=${long}`)).status,
    ).toBe(400);
    const tampered = await request(app(true)).get(
      '/topic-context?surface=search&query[]=example-term',
    );
    expect(tampered.status).toBe(200);
    expect(tampered.body).toEqual({ topics: [] });
  });
});

describe('GET /topic-context/:topicId/stats/:statId', () => {
  it('returns the stat detail', async () => {
    const response = await request(app(true)).get(
      '/topic-context/example-topic/stats/example-stat',
    );
    expect(response.status).toBe(200);
    expect(response.body.headerText).toBe('Example stat header');
    expect(response.body.feedDescriptor).toBe('topicstat|example-topic|example-stat');
  });

  it('is a 404 for an unknown stat, and for every stat while the topic is off', async () => {
    expect((await request(app(true)).get('/topic-context/example-topic/stats/nope')).status).toBe(
      404,
    );
    expect(
      (await request(app(false)).get('/topic-context/example-topic/stats/example-stat')).status,
    ).toBe(404);
  });
});

describe('GET /topic-context/:topicId/stats/:statId/reports', () => {
  it('returns the reports of an enabled stat', async () => {
    const response = await request(app(true)).get(
      '/topic-context/example-topic/stats/example-stat/reports',
    );
    expect(response.body.reports).toHaveLength(1);
  });

  it('is a 404 while the topic is off', async () => {
    const response = await request(app(false)).get(
      '/topic-context/example-topic/stats/example-stat/reports',
    );
    expect(response.status).toBe(404);
  });
});
