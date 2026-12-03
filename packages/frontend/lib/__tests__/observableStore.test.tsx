import TestRenderer, { act } from 'react-test-renderer';
import { Observable } from '@oxy.so/bloom-language/core';
import { observableStore } from '@/lib/observableStore';

/** A `.bloom` `@Observable` class as bloomc emits it: plain fields, written through `$set`. */
class Counter extends Observable {
  count = 0;
  label: string | undefined = 'start';
  hidden = 0;
}

interface CounterState {
  count: number;
  label: string | null;
  increment: () => void;
}

function make() {
  const model = new Counter();
  const snapshot = jest.fn(() => ({
    count: model.count,
    label: model.label ?? null,
    increment: () => model.$set('count', model.count + 1),
  }));
  const useCounter = observableStore<Counter, CounterState>(model, ['count', 'label'], snapshot);
  return { model, snapshot, useCounter };
}

describe('observableStore', () => {
  it('builds the snapshot once until a listed field changes', () => {
    const { model, snapshot, useCounter } = make();
    const first = useCounter.getState();
    expect(useCounter.getState()).toBe(first);
    model.$set('hidden', 1);
    expect(useCounter.getState()).toBe(first);
    expect(snapshot).toHaveBeenCalledTimes(1);

    first.increment();
    const second = useCounter.getState();
    expect(second).not.toBe(first);
    expect(second.count).toBe(1);
  });

  it('writes fields with setState, a TS null as the model’s none', () => {
    const { model, useCounter } = make();
    useCounter.setState({ label: null, count: 4 });
    expect(model.label).toBeUndefined();
    expect(model.count).toBe(4);
    expect(useCounter.getState().label).toBeNull();
  });

  it('tells subscribers the new state and stops after unsubscribe', () => {
    const { model, useCounter } = make();
    const listener = jest.fn();
    const unsubscribe = useCounter.subscribe(listener);
    model.$set('count', 2);
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ count: 2 }));
    unsubscribe();
    model.$set('count', 3);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('draws a component again when the field it selects changes', () => {
    const { model, useCounter } = make();
    const seen: number[] = [];
    function Reader() {
      seen.push(useCounter((state) => state.count));
      useCounter();
      return null;
    }
    act(() => {
      TestRenderer.create(<Reader />);
    });
    act(() => model.$set('count', 5));
    expect(seen.at(-1)).toBe(5);
  });
});
