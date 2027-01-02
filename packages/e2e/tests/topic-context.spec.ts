import { API_ORIGIN } from '../environment';
import { expect, contractTest as test } from '../fixtures';

const source = 'https://example.org/sample.pdf';
const topicId = 'fixture-topic';
const stat = { id: 'fixture-stat', label: 'Sample figure', value: '123' };
const detail = `/topic-context/${topicId}/${stat.id}`;
const descriptor = `topicstat|${topicId}|${stat.id}`;

test('a visitor opens a search notice, its sources and the corresponding feed', async ({
  page,
  candidate,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('https://api.oxy.so/profiles/search**', (route) =>
    route.fulfill({ json: { data: [], pagination: { hasMore: false } } }),
  );
  await page.route(`${API_ORIGIN}/search/overview?**`, (route) =>
    route.fulfill({
      json: {
        lanes: {
          lists: { status: 'ok', items: [] },
          feeds: { status: 'ok', items: [] },
          hashtags: { status: 'ok', items: [] },
          starterPacks: { status: 'ok', items: [] },
        },
      },
    }),
  );

  const feeds: string[] = [];
  await page.route(`${API_ORIGIN}/feed/mtn?**`, (route) => {
    const input = new URL(route.request().url()).searchParams.get('descriptor');
    if (input) feeds.push(input);
    return route.fulfill({ json: { items: [], hasMore: false } });
  });
  await page.route(`${API_ORIGIN}/topic-context?**`, (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('surface') !== 'search' || params.get('query') !== 'sample')
      return route.fallback();
    return route.fulfill({
      json: {
        topics: [
          {
            id: topicId,
            contentVersion: 'one',
            title: 'Sample title',
            body: 'Sample notice',
            stats: [stat],
            sources: [],
            asOf: '2026-02-01',
            statements: [
              { text: 'Not displayed', source: { url: source, label: 'Sample document' } },
            ],
          },
        ],
      },
    });
  });
  const api = `${API_ORIGIN}/topic-context/${topicId}/stats/${stat.id}`;
  await page.route(`${api}?**`, (route) =>
    route.fulfill({
      json: {
        ...stat,
        topicId,
        headerText: 'Sample attribution',
        asOf: '2026-02-01',
        sourceName: 'Sample organization',
        sourceUrl: source,
        sourceAccounts: [{ platform: 'x', handle: 'sample@x.com' }],
        hasReports: true,
        feedDescriptor: descriptor,
      },
    }),
  );
  await page.route(`${api}/reports`, (route) =>
    route.fulfill({
      json: {
        reports: [
          {
            title: 'Sample report',
            sourceName: 'Sample organization',
            url: 'https://example.org/report',
          },
        ],
      },
    }),
  );

  await page.goto('/search?q=sample');
  const notice = page.getByTestId(`topic-context-${topicId}`);
  await expect(notice).toContainText('Sample notice');
  await expect(notice).not.toContainText('Not displayed');
  await expect(notice.getByRole('link', { name: 'Sample document' })).toHaveAttribute(
    'href',
    source,
  );
  const figure = notice.getByRole('link', { name: /Sample figure/ });
  await expect(figure).toHaveAttribute('href', detail);
  await figure.click();
  await expect(page).toHaveURL(new RegExp(`${detail}$`));
  await expect(page.getByTestId('topic-stat-header')).toContainText('Sample attribution');
  await expect(page.getByTestId('topic-stat-accounts')).toHaveCount(0);
  await page.getByTestId('topic-stat-sources').click();
  await expect(page.getByRole('link', { name: 'Sample report' })).toHaveAttribute(
    'href',
    'https://example.org/report',
  );
  await expect(page.getByRole('link', { name: '@sample@x.com' })).toHaveAttribute(
    'href',
    '/@sample@x.com',
  );
  await expect.poll(() => feeds).toContain(descriptor);
  expect(candidate.scriptErrors).toEqual([]);
});
