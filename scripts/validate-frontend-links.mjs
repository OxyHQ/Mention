#!/usr/bin/env bun

/** Check Expo links using the TypeScript syntax tree. Do not execute the app,
 * read API request URLs as navigation or depend on a generated .expo folder. */
import { frontendFiles } from './lib/frontend-sources.mjs';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { routePattern } from '../deploy/web/expo-routes.mjs';

const repositoryRoot = process.env.FRONTEND_LINKS_ROOT
  ? resolve(process.env.FRONTEND_LINKS_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FRONTEND = 'packages/frontend';
const MINIMUM_ROUTES = 40;
const MINIMUM_LINKS = 30;

// Unknown pieces of a template can supply dynamic values, but never erase a
// misspelled static part. A whole substitution may represent a nested subpath.
const DYNAMIC = '\u0000';

function segmentMatches(segment, route) {
  if (/^\[.+\]$/.test(segment)) return segment === route.value;
  if (route.kind === 'param' || route.kind === 'optional') return true;
  if (route.kind === 'handle') return /^(?:@|%40).+/.test(segment) || segment.startsWith(DYNAMIC);
  if (!segment.includes(DYNAMIC)) return segment === route.value;
  const pattern = segment.split(DYNAMIC).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${pattern.join('.*')}$`).test(route.value);
}

function match(link, route, at = 0, depth = 0) {
  const part = route[depth];
  if (!part) return at === link.length;
  const segment = link[at];
  if (part.kind === 'group') {
    if (segment === part.value) return match(link, route, at + 1, depth + 1);
    return match(link, route, at, depth + 1);
  }
  if (part.kind === 'optional' && match(link, route, at, depth + 1)) return true;
  if (!segment || /^\(.+\)$/.test(segment)) return false;
  if (part.kind === 'rest') return !segment.startsWith('[') || segment === part.value;
  if (!segmentMatches(segment, part)) return false;
  return (
    match(link, route, at + 1, depth + 1) ||
    (segment === DYNAMIC && match(link, route, at, depth + 1))
  );
}

export function resolves(text, routes) {
  const path = text.split(/[?#]/, 1)[0];
  const link = path.split('/').filter(Boolean);
  return routes.some((route) => match(link, route));
}

const methods = new Set(['push', 'replace', 'navigate', 'dismissTo', 'prefetch']);
const callbacks = new Set([
  'onPlace',
  'onLink',
  'requestSettings',
  'redirectSystemPath',
  'navigate',
]);
const linkFields = new Set(['href', 'pathname', 'seeMorePath']);

function unwrap(node) {
  while (
    node &&
    (ts.isAsExpression(node) ||
      ts.isTypeAssertionExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isParenthesizedExpression(node))
  ) {
    node = node.expression;
  }
  return node;
}

function isRouterHook(node) {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    /^(useRouter|useNavigation|usePanelRouter|useOptionalPanelRouter)$/.test(node.expression.text)
  );
}

function returnsAddress(fn, source) {
  if (fn.type && /\bHref\b/.test(fn.type.getText(source))) return true;
  const name = fn.name?.text ?? fn.parent?.name?.text ?? '';
  // A generic `path(id)` is a common service endpoint builder. Require a
  // navigation-facing name or an Expo Href annotation for standalone returns.
  return /(?:href|address|route|.+path|destination|target|link)$/i.test(name);
}

/** Settings opens a modal directly. Only requestSettings accepts these page
 * IDs. A router.push or Link still has to resolve to an Expo file. */
async function settingsRoutes(file) {
  if (!file) return [];
  const source = ts.createSourceFile(file, await readFile(file, 'utf8'), ts.ScriptTarget.Latest);
  const routes = [];
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const decl of statement.declarationList.declarations) {
      if (decl.name.text !== 'SETTINGS_PAGE_IDS') continue;
      const pages = unwrap(decl.initializer);
      if (!pages || !ts.isArrayLiteralExpression(pages)) continue;
      for (const page of pages.elements) {
        if (!ts.isStringLiteralLike(page)) continue;
        routes.push(routePattern(`settings/${page.text}.tsx`));
        if (page.text === 'account') routes.push(routePattern('settings/index.tsx'));
        if (page.text === 'edit-profile') routes.push(routePattern('edit-profile.tsx'));
      }
    }
  }
  return routes;
}

function addressLiterals(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const bindings = new Map();
  const routers = new Set(['router', 'navigation', 'panelRouter']);
  const actions = new Set(callbacks);
  const found = new Map();

  function collect(node) {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const value = unwrap(node.initializer);
      if (ts.isIdentifier(node.name) && node.parent.flags & ts.NodeFlags.Const) {
        const name = node.name.text;
        // Ambiguous local names cannot safely be resolved across scopes.
        bindings.set(name, bindings.has(name) ? null : value);
      }
      if (isRouterHook(value)) {
        if (ts.isIdentifier(node.name)) routers.add(node.name.text);
        else if (ts.isObjectBindingPattern(node.name)) {
          for (const entry of node.name.elements) {
            if (methods.has(entry.propertyName?.text ?? entry.name.text))
              actions.add(entry.name.text);
          }
        }
      }
    }
    ts.forEachChild(node, collect);
  }
  collect(source);

  function check(input, depth = 0, settings = false) {
    const node = unwrap(input);
    if (!node || depth > 12) return;
    if (ts.isIdentifier(node)) return check(bindings.get(node.text), depth + 1, settings);
    if (ts.isConditionalExpression(node)) {
      check(node.whenTrue, depth + 1, settings);
      check(node.whenFalse, depth + 1, settings);
      return;
    }
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (
        operator === ts.SyntaxKind.BarBarToken ||
        operator === ts.SyntaxKind.QuestionQuestionToken
      )
        check(node.left, depth + 1, settings);
      if (
        [
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
          ts.SyntaxKind.AmpersandAmpersandToken,
        ].includes(operator)
      )
        check(node.right, depth + 1, settings);
      if (operator !== ts.SyntaxKind.PlusToken) return;
    }
    const value = pathText(node);
    if (!value.startsWith('/') || value.startsWith('//')) return;
    const offset = node.getStart(source);
    found.set(`${offset}:${settings}`, {
      text: value,
      settings,
      line: source.getLineAndCharacterOfPosition(offset).line + 1,
    });
  }

  function pathText(input) {
    const node = unwrap(input);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isTemplateExpression(node)) {
      let path = node.head.text;
      for (const span of node.templateSpans) path += pathText(span.expression) + span.literal.text;
      return path;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
      return pathText(node.left) + pathText(node.right);
    return DYNAMIC;
  }

  function visit(node, fn) {
    const enclosing = ts.isFunctionLike(node) ? node : fn;
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      if (ts.isPropertyAccessExpression(callee) && methods.has(callee.name.text)) {
        const target = unwrap(callee.expression);
        if (routers.has(target.text) || routers.has(target.name?.text) || isRouterHook(target))
          check(node.arguments[0]);
      } else if (ts.isIdentifier(callee) && actions.has(callee.text))
        check(node.arguments[0], 0, callee.text === 'requestSettings');
    } else if (ts.isJsxAttribute(node) && linkFields.has(node.name.text)) {
      const initial = node.initializer;
      check(initial && ts.isJsxExpression(initial) ? initial.expression : initial);
    } else if (ts.isPropertyAssignment(node) && linkFields.has(node.name.text)) {
      check(node.initializer);
    } else if (ts.isShorthandPropertyAssignment(node) && linkFields.has(node.name.text)) {
      check(node.name);
    } else if (ts.isReturnStatement(node) && fn && returnsAddress(fn, source)) {
      check(node.expression);
    } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body) && returnsAddress(node, source)) {
      check(node.body);
    }
    ts.forEachChild(node, (child) => visit(child, enclosing));
  }
  visit(source);
  return found.values();
}

const frontend = join(repositoryRoot, FRONTEND);
const appDir = join(frontend, 'app');
const files = await frontendFiles(frontend);
const settings = await settingsRoutes(
  files.find((file) => file === join(frontend, 'components/settings/settingsRoutes.ts')),
);
const routes = files
  .filter((file) => file.startsWith(join(appDir, '/')))
  .map((file) => routePattern(relative(appDir, file)))
  .filter(Boolean);
const problems = [];
let links = 0;
for (const file of files) {
  const path = relative(repositoryRoot, file).replaceAll('\\', '/');
  for (const literal of addressLiterals(file, await readFile(file, 'utf8'))) {
    links += 1;
    if (!resolves(literal.text, literal.settings ? settings : routes)) {
      const display = literal.text.replaceAll(DYNAMIC, ':dynamic');
      const missing = literal.settings ? 'Settings page' : `file route of ${FRONTEND}/app`;
      problems.push(`${path}:${literal.line}: "${display}" leads to no ${missing}`);
    }
  }
}
if (routes.length < MINIMUM_ROUTES) {
  problems.push(
    `[vacuity] only ${routes.length} file routes (expected at least ${MINIMUM_ROUTES})`,
  );
}
if (links < MINIMUM_LINKS) {
  problems.push(`[vacuity] only ${links} links read (expected at least ${MINIMUM_LINKS})`);
}
if (problems.length > 0) {
  console.error(`validate-frontend-links: ${problems.length} problem(s)`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(
  `validate-frontend-links: ${links} links, every one reaches one of ${routes.length} file routes`,
);
