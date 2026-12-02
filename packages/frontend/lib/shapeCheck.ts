/**
 * A small runtime shape checker for untrusted JSON, with zod v4's semantics for
 * the part of zod the notification contract used (`types/validation`).
 *
 * zod is ~460 KB of the Android bundle (its schema classes, its core and its ~50
 * error locales; Metro does not split `import()` on native, so the lazy load
 * that keeps it out of web startup keeps nothing out of the Android bundle).
 * The contract needs strings, numbers, booleans, enums, arrays, stripping and
 * passthrough objects, optional/nullable/default and a refinement, so this is
 * that and nothing else. What it accepts, what it rejects and what it returns
 * match zod for those schemas; `types/__tests__/validationParity.test.ts` holds
 * the two side by side.
 *
 * zod semantics kept on purpose:
 * - an object rejects null and arrays; a stripping object (`object`) returns only
 *   its known keys, a passthrough one (`looseObject`) also every unknown key as is;
 * - an optional key that is absent stays absent; one present as `undefined` is
 *   returned as `undefined`; a `withDefault` fills it in;
 * - `number` rejects NaN and the infinities;
 * - every issue is collected, and a refinement runs only on a value that passed.
 */

export type PathKey = string | number;

export interface ShapeIssue {
  code: 'invalid_type' | 'invalid_value' | 'custom';
  message: string;
  path: PathKey[];
}

export interface RefinementContext {
  addIssue(issue: { code: 'custom'; message: string; path?: PathKey[] }): void;
}

export type SafeParseResult<T> =
  | { success: true; data: T }
  | { success: false; error: { issues: ShapeIssue[] } };

type Run<T> = (value: unknown, path: PathKey[], issues: ShapeIssue[]) => T;

export interface Shape<T> {
  /** @internal Checks `value` at `path`, pushing what is wrong onto `issues`. */
  readonly run: Run<T>;
  safeParse(value: unknown): SafeParseResult<T>;
  parse(value: unknown): T;
  optional(): Shape<T | undefined>;
  nullable(): Shape<T | null>;
  withDefault(value: Exclude<T, undefined>): Shape<Exclude<T, undefined>>;
  superRefine(refine: (value: T, context: RefinementContext) => void): Shape<T>;
}

export type Infer<S> = S extends Shape<infer T> ? T : never;

type Simplify<T> = { [K in keyof T]: T[K] } & {};
type Fields = Record<string, Shape<unknown>>;
type OptionalKeys<F extends Fields> = {
  [K in keyof F]: undefined extends Infer<F[K]> ? K : never;
}[keyof F];
type ObjectOutput<F extends Fields> = Simplify<
  { [K in Exclude<keyof F, OptionalKeys<F>>]: Infer<F[K]> } & {
    [K in OptionalKeys<F>]?: Infer<F[K]>;
  }
>;

function received(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number' && Number.isNaN(value)) return 'NaN';
  return typeof value;
}

function typeIssue(issues: ShapeIssue[], path: PathKey[], expected: string, value: unknown) {
  issues.push({
    code: 'invalid_type',
    message: `Invalid input: expected ${expected}, received ${received(value)}`,
    path,
  });
}

function shape<T>(run: Run<T>): Shape<T> {
  const self: Shape<T> = {
    run,
    safeParse(value) {
      const issues: ShapeIssue[] = [];
      const data = run(value, [], issues);
      return issues.length === 0 ? { success: true, data } : { success: false, error: { issues } };
    },
    parse(value) {
      const result = self.safeParse(value);
      if (result.success) return result.data;
      throw new TypeError(result.error.issues[0]?.message ?? 'Invalid input');
    },
    optional: () =>
      shape((value, path, issues) => (value === undefined ? undefined : run(value, path, issues))),
    nullable: () =>
      shape((value, path, issues) => (value === null ? null : run(value, path, issues))),
    withDefault: (fallback) =>
      shape((value, path, issues) =>
        value === undefined ? fallback : (run(value, path, issues) as Exclude<T, undefined>),
      ),
    superRefine: (refine) =>
      shape((value, path, issues) => {
        const before = issues.length;
        const output = run(value, path, issues);
        if (issues.length === before) {
          refine(output, {
            addIssue: (issue) =>
              issues.push({
                code: issue.code,
                message: issue.message,
                path: [...path, ...(issue.path ?? [])],
              }),
          });
        }
        return output;
      }),
  };
  return self;
}

function primitive<T>(expected: string, accepts: (value: unknown) => boolean): Shape<T> {
  return shape((value, path, issues) => {
    if (!accepts(value)) typeIssue(issues, path, expected, value);
    return value as T;
  });
}

export const string = (): Shape<string> =>
  primitive('string', (value) => typeof value === 'string');
export const number = (): Shape<number> =>
  primitive('number', (value) => typeof value === 'number' && Number.isFinite(value));
export const boolean = (): Shape<boolean> =>
  primitive('boolean', (value) => typeof value === 'boolean');
export const unknown = (): Shape<unknown> => shape((value) => value);

export function enumOf<const V extends readonly string[]>(values: V): Shape<V[number]> {
  const allowed = new Set<unknown>(values);
  return shape((value, path, issues) => {
    if (!allowed.has(value)) {
      issues.push({
        code: 'invalid_value',
        message: `Invalid option: expected one of ${values.map((v) => JSON.stringify(v)).join('|')}`,
        path,
      });
    }
    return value as V[number];
  });
}

export function array<T>(element: Shape<T>): Shape<T[]> {
  return shape((value, path, issues) => {
    if (!Array.isArray(value)) {
      typeIssue(issues, path, 'array', value);
      return value as T[];
    }
    // By index, not `map`: a hole is checked as `undefined`, as zod checks it.
    const output: T[] = [];
    for (let index = 0; index < value.length; index += 1) {
      output.push(element.run(value[index], [...path, index], issues));
    }
    return output;
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function objectShape<F extends Fields, Out>(fields: F, passthrough: boolean): Shape<Out> {
  const known = new Set(Object.keys(fields));
  return shape((value, path, issues) => {
    if (!isObject(value)) {
      typeIssue(issues, path, 'object', value);
      return value as Out;
    }
    const output: Record<string, unknown> = {};
    for (const key of known) {
      const result = fields[key].run(value[key], [...path, key], issues);
      if (result !== undefined) output[key] = result;
      else if (key in value) output[key] = undefined;
    }
    if (passthrough) {
      for (const key of Object.keys(value)) if (!known.has(key)) output[key] = value[key];
    }
    return output as Out;
  });
}

/** zod's `z.object`: unknown keys are dropped from the result. */
export const object = <F extends Fields>(fields: F): Shape<ObjectOutput<F>> =>
  objectShape(fields, false);

/** zod's `z.looseObject`: unknown keys are kept, as they came. */
export const looseObject = <F extends Fields>(
  fields: F,
): Shape<Simplify<ObjectOutput<F> & { [key: string]: unknown }>> => objectShape(fields, true);
