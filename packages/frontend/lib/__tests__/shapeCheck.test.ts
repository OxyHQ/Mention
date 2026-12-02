import * as s from '../shapeCheck';

/**
 * `lib/shapeCheck`'s own semantics. Its parity with zod for the notification
 * contract is in `types/__tests__/validationParity.test.ts`.
 */

describe('shapeCheck', () => {
  it('parse returns the value or throws the first issue', () => {
    expect(s.string().parse('a')).toBe('a');
    expect(() => s.string().parse(1)).toThrow('Invalid input: expected string, received number');
    expect(() => s.object({ id: s.string() }).parse(null)).toThrow('received null');
  });

  it('numbers are finite', () => {
    expect(s.number().safeParse(1.5).success).toBe(true);
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, '1']) {
      expect(s.number().safeParse(value).success).toBe(false);
    }
  });

  it('optional, nullable and withDefault', () => {
    expect(s.string().optional().safeParse(undefined)).toEqual({ success: true, data: undefined });
    expect(s.string().nullable().safeParse(null)).toEqual({ success: true, data: null });
    expect(s.string().nullable().safeParse(undefined).success).toBe(false);
    expect(s.boolean().withDefault(false).safeParse(undefined)).toEqual({
      success: true,
      data: false,
    });
    expect(s.boolean().withDefault(false).safeParse('no').success).toBe(false);
  });

  it('enums accept their values only', () => {
    const kind = s.enumOf(['a', 'b']);
    expect(kind.safeParse('b').success).toBe(true);
    const failed = kind.safeParse('c');
    expect(failed.success).toBe(false);
    if (!failed.success) {
      expect(failed.error.issues[0]).toMatchObject({ code: 'invalid_value', path: [] });
    }
  });

  it('arrays check every slot, holes included, and report the index', () => {
    const list = s.array(s.string());
    expect(list.safeParse(['a', 'b'])).toEqual({ success: true, data: ['a', 'b'] });
    const sparse = ['a'];
    sparse[2] = 'c';
    const failed = list.safeParse(sparse);
    expect(failed.success).toBe(false);
    if (!failed.success) expect(failed.error.issues[0].path).toEqual([1]);
    expect(list.safeParse('a').success).toBe(false);
  });

  it('object strips unknown keys, looseObject keeps them, and both keep present undefined', () => {
    const fields = { a: s.string(), b: s.string().optional() };
    expect(s.object(fields).parse({ a: 'x', b: undefined, c: 1 })).toStrictEqual({
      a: 'x',
      b: undefined,
    });
    expect(s.looseObject(fields).parse({ a: 'x', c: 1 })).toStrictEqual({ a: 'x', c: 1 });
    expect(s.object(fields).safeParse([]).success).toBe(false);
  });

  it('a refinement runs only on a value that passed, with its path', () => {
    const refine = jest.fn((value: { a: string }, context: s.RefinementContext) => {
      if (value.a === 'bad') context.addIssue({ code: 'custom', message: 'bad a', path: ['a'] });
    });
    const shape = s.object({ inner: s.object({ a: s.string() }).superRefine(refine) });
    expect(shape.safeParse({ inner: { a: 1 } }).success).toBe(false);
    expect(refine).not.toHaveBeenCalled();
    const failed = shape.safeParse({ inner: { a: 'bad' } });
    expect(failed.success).toBe(false);
    if (!failed.success) {
      expect(failed.error.issues).toEqual([
        { code: 'custom', message: 'bad a', path: ['inner', 'a'] },
      ]);
    }
  });
});
