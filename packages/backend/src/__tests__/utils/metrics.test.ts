import { afterEach, describe, expect, it } from 'bun:test';
import { createEmfPublisher, type EmfPublisher } from '@oxy.so/telemetry/metrics';
import { MetricsCollector, metrics } from '../../utils/metrics';

afterEach(() => {
  metrics.reset();
});

describe('bounded metrics registry', () => {
  it('rejects undeclared metric names at runtime', () => {
    const incrementUnknown = metrics.incrementCounter.bind(metrics) as (name: string) => void;

    expect(() => incrementUnknown('request_for_user_123')).toThrow('Unknown metric');
  });

  it('reserves a collapsed series before reaching the cardinality cap', async () => {
    for (let index = 0; index < 400; index += 1) {
      metrics.incrementCounter('feed_discovery_gated_total', 1, {
        reason: `reason_${index}`,
        source: `source_${index}`,
        shadow: 'false',
      });
    }

    const series = metrics.getSeries('feed_discovery_gated_total');

    expect(series.length).toBeLessThanOrEqual(256);
    expect(series.some(({ labels }) => labels.reason === 'other')).toBe(true);
  });

  it('publishes each observation to CloudWatch EMF with its labels as properties', () => {
    const published: unknown[] = [];
    const publisher: EmfPublisher = {
      record: (metric, value, labels) => published.push({ metric, value, labels }),
      flush: () => {},
      stop: () => {},
    };
    const collector = new MetricsCollector(publisher);

    collector.incrementCounter('trending_calculation_total', 1, { result: 'success' });
    collector.recordLatency('feed_ranking_duration_ms', 12);

    expect(published).toEqual([
      {
        metric: { name: 'trending_calculation_total', unit: 'Count', kind: 'sum' },
        value: 1,
        labels: { result: 'success' },
      },
      {
        metric: { name: 'feed_ranking_duration_ms', unit: 'Milliseconds', kind: 'distribution' },
        value: 12,
        labels: {},
      },
    ]);
  });

  it('publishes the request latency with client and route group as its one extra dimension set', () => {
    const lines: string[] = [];
    const publisher = createEmfPublisher({
      namespace: 'Mention/Backend',
      service: 'mention',
      write: (line) => lines.push(line),
    });
    const collector = new MetricsCollector(publisher);

    collector.recordLatency('http_request_duration_ms', 12, {
      method: 'GET',
      route: '/feed/mtn',
      status: '2xx',
      client: 'human',
      route_group: 'api',
    });
    collector.recordLatency('http_request_duration_ms', 30, {
      method: 'GET',
      route: '/p/:id',
      status: '2xx',
      client: 'crawler',
      route_group: 'web',
    });
    publisher.stop();

    const emitted = lines.map((line) => JSON.parse(line));
    expect(emitted).toHaveLength(2);
    for (const line of emitted) {
      expect(line._aws.CloudWatchMetrics[0].Dimensions).toEqual([
        ['Service'],
        ['Service', 'client', 'route_group'],
      ]);
    }
    expect(
      emitted.map(({ client, route_group, route }) => ({ client, route_group, route })),
    ).toEqual([
      { client: 'human', route_group: 'api', route: '/feed/mtn' },
      { client: 'crawler', route_group: 'web', route: '/p/:id' },
    ]);
  });

  it('closes the two dimension labels to their known values', () => {
    metrics.recordLatency('http_request_duration_ms', 5, {
      method: 'GET',
      route: '/feed/mtn',
      status: '2xx',
      client: 'Googlebot',
      route_group: 'admin',
    });

    expect(metrics.getSeries('http_request_duration_ms')[0]?.labels).toMatchObject({
      client: 'other',
      route_group: 'other',
    });
  });

  it('adds no dimension set to a metric that names none', () => {
    const published: unknown[] = [];
    const collector = new MetricsCollector({
      record: (metric) => published.push(metric),
      flush: () => {},
      stop: () => {},
    });

    collector.recordLatency('db_request_duration_ms', 3, { method: 'GET', route: '/feed/mtn' });

    expect(published).toEqual([
      { name: 'db_request_duration_ms', unit: 'Milliseconds', kind: 'distribution' },
    ]);
  });
});
