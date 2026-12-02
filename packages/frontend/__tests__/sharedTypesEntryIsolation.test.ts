import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const frontendRoot = path.resolve(__dirname, '..');

function sourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name.startsWith('.') ||
        /^(node_modules|dist.*|__tests__|__fixtures__|__perf__)$/.test(entry.name)
        ? []
        : sourceFiles(filename);
    }
    // A module written in Bloom's language is its `.bloom` file; its `.d.bloom.ts` is a generated
    // declaration (TS reads `.d.<ext>.ts` as one), which emits nothing.
    return (/\.tsx?$/.test(entry.name) && !/\.d(\.bloom)?\.ts$/.test(entry.name)) ||
      entry.name.endsWith('.bloom')
      ? [filename]
      : [];
  });
}

function retainsRootImport(source: string, filename: string): boolean {
  const { outputText } = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  });
  const compiled = ts.createSourceFile(filename, outputText, ts.ScriptTarget.Latest);
  return compiled.statements.some(
    (statement) =>
      (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === '@mention/shared-types',
  );
}

/**
 * A `.bloom` module's import of the root barrel stays at runtime unless every name it takes is a
 * type (`import { type HydratedPost } from "@mention/shared-types"`), as TS erases them.
 */
function bloomRetainsRootImport(source: string): boolean {
  return [
    ...source.matchAll(/^import\s+(type\s+)?\{([^}]*)\}\s*from\s*"@mention\/shared-types"/gm),
  ].some(
    ([, typeOnly, names]) =>
      !typeOnly &&
      names
        .split(',')
        .map((name) => name.trim())
        .some((name) => name !== '' && !name.startsWith('type ')),
  );
}

describe('shared-types frontend runtime boundary', () => {
  it('distinguishes erased types from a runtime root-barrel dependency', () => {
    expect(
      retainsRootImport(
        "import type { HydratedPost } from '@mention/shared-types'; export type Post = HydratedPost;",
        'types.ts',
      ),
    ).toBe(false);
    expect(
      retainsRootImport(
        "import { PostVisibility } from '@mention/shared-types'; export const visibility = PostVisibility;",
        'runtime.ts',
      ),
    ).toBe(true);
    expect(
      retainsRootImport(
        "import { PostVisibility } from '@mention/shared-types/post'; export const visibility = PostVisibility;",
        'leaf.ts',
      ),
    ).toBe(false);
  });

  it('keeps protocol schemas and their second Zod runtime out of frontend entry imports', () => {
    const candidates = sourceFiles(frontendRoot).filter((filename) =>
      /['"]@mention\/shared-types['"]/.test(fs.readFileSync(filename, 'utf8')),
    );
    expect(candidates.length).toBeGreaterThan(50);
    const runtimeRoots = candidates
      .filter((filename) =>
        filename.endsWith('.bloom')
          ? bloomRetainsRootImport(fs.readFileSync(filename, 'utf8'))
          : retainsRootImport(fs.readFileSync(filename, 'utf8'), filename),
      )
      .map((filename) => path.relative(frontendRoot, filename));
    expect(runtimeRoots).toEqual([]);
  });
});
