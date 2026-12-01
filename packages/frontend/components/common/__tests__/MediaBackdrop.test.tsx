import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Image } from 'expo-image';
import { PosterWithBackdrop, type PosterWithBackdropProps } from '../MediaBackdrop.bloom';
import { toElement } from '@oxy.so/bloom-language/core';

const URI = 'https://cdn.example/poster.jpg';
const BASE = { uri: URI, boxAspectRatio: 16 / 9 };

let renderer: TestRenderer.ReactTestRenderer;

function render(props: PosterWithBackdropProps) {
  act(() => {
    renderer = TestRenderer.create(toElement(PosterWithBackdrop({ ...props })));
  });
}

const images = () => renderer.root.findAllByType(Image);
/** The sharp poster is the one image that is never blurred. */
const poster = () => images().filter((node) => node.props.blurRadius === undefined)[0];
const blurred = () => images().filter((node) => node.props.blurRadius !== undefined);

function load(width: number, height: number) {
  act(() => {
    poster().props.onLoad({ source: { width, height } });
  });
}

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => renderer.unmount());
});

describe('PosterWithBackdrop', () => {
  it('fills with one image when the poster matches the box', () => {
    render({ ...BASE, aspectRatio: 16 / 9 });
    load(320, 180);

    expect(images()).toHaveLength(1);
    expect(poster().props.contentFit).toBe('cover');
  });

  it('shows a vertical poster whole over a blurred copy from the same URL and cache', () => {
    render({ ...BASE, aspectRatio: 9 / 16 });
    load(180, 320);

    expect(poster().props.contentFit).toBe('contain');
    expect(blurred()).toHaveLength(1);
    expect(blurred()[0].props.source).toEqual(poster().props.source);
    expect(blurred()[0].props.cachePolicy).toBe(poster().props.cachePolicy);
    expect(blurred()[0].props.contentFit).toBe('cover');
    expect(blurred()[0].props.blurRadius).toBeGreaterThan(0);
    // Drawn first, so the whole poster sits on top of it.
    expect(images()[0]).toBe(blurred()[0]);
  });

  it('hides the blurred copy from assistive technology, on web too', () => {
    render({ ...BASE, aspectRatio: 9 / 16 });
    load(180, 320);

    const clip = renderer.root.findAll(
      (node) => node.props.testID === 'media-backdrop' && typeof node.type === 'string',
    )[0];
    expect(clip.props['aria-hidden']).toBe(true);
  });

  it('asks for the blurred copy only once the poster has loaded', () => {
    render({ ...BASE, aspectRatio: 9 / 16 });

    expect(images()).toHaveLength(1);
    expect(poster().props.contentFit).toBe('contain');
  });

  it('learns the shape from the poster when none is stored', () => {
    render(BASE);
    expect(poster().props.contentFit).toBe('cover');

    load(180, 320);

    expect(poster().props.contentFit).toBe('contain');
    expect(blurred()).toHaveLength(1);
  });

  it('keeps filling when the loaded poster reports no usable size', () => {
    render(BASE);
    load(0, 0);

    expect(images()).toHaveLength(1);
    expect(poster().props.contentFit).toBe('cover');
  });

  it('starts over when a recycled cell is handed another poster', () => {
    render(BASE);
    load(180, 320);

    act(() => {
      renderer.update(
        toElement(PosterWithBackdrop({ ...BASE, uri: 'https://cdn.example/other.jpg' })),
      );
    });

    expect(images()).toHaveLength(1);
    expect(poster().props.contentFit).toBe('cover');
  });

  it('reports a failed poster to its owner', () => {
    const onError = jest.fn();
    render({ ...BASE, onError });
    act(() => {
      poster().props.onError();
    });

    expect(onError).toHaveBeenCalledTimes(1);
  });
});
