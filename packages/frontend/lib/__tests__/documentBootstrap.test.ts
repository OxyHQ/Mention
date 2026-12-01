/**
 * @jest-environment jsdom
 */
import {
  __documentBootstrapForTests,
  bootstrapProfileFor,
  takeBootstrapPost,
} from '@/lib/documentBootstrap.web';

// The real identity normalizer, through core's CommonJS build (Jest cannot load
// the ESM entry the app resolves). `jest.mock` is hoisted above the import.
jest.mock('@oxy.so/core', () =>
  jest.requireActual('../../../../node_modules/@oxy.so/core/dist/cjs/utils/userIdentity.js'),
);

function serve(json: string | null): void {
  document.getElementById('mention-bootstrap')?.remove();
  if (json !== null) {
    const element = document.createElement('script');
    element.type = 'application/json';
    element.id = 'mention-bootstrap';
    element.textContent = json;
    document.head.appendChild(element);
  }
  __documentBootstrapForTests.reset();
}

const nate = { id: 'oxy-nate', username: 'nate', name: { displayName: 'Nate' } };

describe('bootstrapProfileFor', () => {
  afterEach(() => serve(null));

  it('returns the served profile for the handle the document was served for', () => {
    serve(JSON.stringify({ profile: { handle: 'Nate', data: nate } }));
    expect(bootstrapProfileFor('@nate')).toEqual(
      expect.objectContaining({ id: 'oxy-nate', username: 'nate' }),
    );
  });

  it('returns nothing for any other handle', () => {
    serve(JSON.stringify({ profile: { handle: 'nate', data: nate } }));
    expect(bootstrapProfileFor('ada')).toBeNull();
  });

  it('refuses a payload whose username the route does not own and no proven alias names', () => {
    serve(
      JSON.stringify({ profile: { handle: 'nate', data: { ...nate, username: 'someone-else' } } }),
    );
    expect(bootstrapProfileFor('nate')).toBeNull();
  });

  it('is absent without a block, with a malformed one, or without an id', () => {
    serve(null);
    expect(bootstrapProfileFor('nate')).toBeNull();
    serve('{not json');
    expect(bootstrapProfileFor('nate')).toBeNull();
    serve(JSON.stringify({ profile: { handle: 'nate', data: { username: 'nate' } } }));
    expect(bootstrapProfileFor('nate')).toBeNull();
  });
});

describe('bootstrapProfileFor on native', () => {
  it('has no document, so never a profile', () => {
    // The explicit file: the platform default Metro serves native builds.
    const native =
      jest.requireActual<typeof import('@/lib/documentBootstrap')>('../documentBootstrap.ts');
    expect(native.bootstrapProfileFor('nate')).toBeNull();
  });
});

describe('takeBootstrapPost', () => {
  afterEach(() => serve(null));

  const post = { id: 'post-1', user: { id: 'author-1' }, content: { text: 'hi' } };

  it('hands out the served post once, for its own id only', () => {
    serve(JSON.stringify({ post: { id: 'post-1', data: post } }));
    expect(takeBootstrapPost('post-2')).toBeNull();
    expect(takeBootstrapPost('post-1')).toEqual(post);
    // Once: a later read of the same post asks the server.
    expect(takeBootstrapPost('post-1')).toBeNull();
  });

  it('is absent without a block, with a malformed one, or for a payload of another post', () => {
    serve(null);
    expect(takeBootstrapPost('post-1')).toBeNull();
    serve('{not json');
    expect(takeBootstrapPost('post-1')).toBeNull();
    serve(JSON.stringify({ post: { id: 'post-1', data: { ...post, id: 'post-9' } } }));
    expect(takeBootstrapPost('post-1')).toBeNull();
    serve(JSON.stringify({ post: { id: 'post-1', data: { id: 'post-1' } } }));
    expect(takeBootstrapPost('post-1')).toBeNull();
  });

  it('is never there on native', () => {
    const native =
      jest.requireActual<typeof import('@/lib/documentBootstrap')>('../documentBootstrap.ts');
    expect(native.takeBootstrapPost('post-1')).toBeNull();
  });
});
