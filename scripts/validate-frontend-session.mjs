#!/usr/bin/env bun

/**
 * The SDK owns the account and the restore phase. Check real application code
 * without executing the router or requiring a running session.
 */
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { frontendFiles } from './lib/frontend-sources.mjs';

const root = process.env.FRONTEND_SESSION_ROOT
  ? resolve(process.env.FRONTEND_SESSION_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');
const frontend = join(root, 'packages/frontend');
const files = await frontendFiles(frontend);
const gate = 'components/common/SignInRequired.tsx';
const client = 'utils/api.ts';
const problems = [];
const guarded = new Set();
let sessions = 0;
let providers = 0;
let linked = false;

function importsOf(source) {
  const names = new Map();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue;
    const module = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    if (clause?.name) names.set(clause.name.text, { module, name: 'default' });
    if (bindings && ts.isNamespaceImport(bindings))
      names.set(bindings.name.text, { module, name: '*' });
    if (bindings && ts.isNamedImports(bindings)) {
      for (const item of bindings.elements) {
        if (!item.isTypeOnly)
          names.set(item.name.text, { module, name: (item.propertyName ?? item.name).text });
      }
    }
  }
  return (node) => {
    if (ts.isIdentifier(node)) return names.get(node.text) ?? { name: node.text };
    if (ts.isPropertyAccessExpression(node)) {
      return { module: names.get(node.expression.text)?.module, name: node.name.text };
    }
    return {};
  };
}

// Only a guard in the owning component counts. Comments, imports, sibling
// functions and effects cannot stand in for the actual pending and denied paths.
function hasGuard(node, identify) {
  let owner = node;
  while (owner && !ts.isFunctionLike(owner)) owner = owner.parent;
  if (!owner?.body || !ts.isBlock(owner.body)) return false;
  const keys = new Map();
  // A rendering callback can close over its screen's useAuth() result.
  for (let scope = owner.body; scope; scope = scope.parent) {
    if (!ts.isBlock(scope)) continue;
    for (const statement of scope.statements) {
      if (statement.pos >= node.pos || !ts.isVariableStatement(statement)) continue;
      for (const item of statement.declarationList.declarations) {
        if (
          !ts.isObjectBindingPattern(item.name) ||
          !item.initializer ||
          !ts.isCallExpression(item.initializer)
        )
          continue;
        const hook = identify(item.initializer.expression);
        if (hook.name !== 'useAuth' || hook.module !== '@oxy.so/services/ui/client') continue;
        for (const binding of item.name.elements) {
          const key = (binding.propertyName ?? binding.name).text;
          if (!keys.has(key)) keys.set(key, binding.name.text);
        }
      }
    }
  }
  function checks(expr, key, negative = false) {
    if (!expr) return false;
    if (ts.isParenthesizedExpression(expr)) return checks(expr.expression, key, negative);
    if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.BarBarToken)
      return checks(expr.left, key, negative) || checks(expr.right, key, negative);
    if (negative)
      return (
        ts.isPrefixUnaryExpression(expr) &&
        expr.operator === ts.SyntaxKind.ExclamationToken &&
        checks(expr.operand, key)
      );
    return ts.isIdentifier(expr) && expr.text === keys.get(key);
  }
  let denied = false;
  for (let child = node; child.parent !== owner; child = child.parent) {
    const parent = child.parent;
    const isIf = ts.isIfStatement(parent);
    if (isIf || ts.isConditionalExpression(parent)) {
      const condition = isIf ? parent.expression : parent.condition;
      if (child === (isIf ? parent.thenStatement : parent.whenTrue)) {
        if (checks(condition, 'canUsePrivateApi', true)) denied = true;
      } else if (denied && checks(condition, 'isPrivateApiPending')) return true;
    }
    if (!denied || !ts.isBlock(parent)) continue;
    for (const earlier of parent.statements) {
      if (earlier === child) break;
      if (!ts.isIfStatement(earlier) || !checks(earlier.expression, 'isPrivateApiPending'))
        continue;
      const body = earlier.thenStatement;
      const last = ts.isBlock(body) ? body.statements.at(-1) : body;
      if (last && ts.isReturnStatement(last)) return true;
    }
  }
  return false;
}

function inspect(file, text) {
  if (
    !/OxyServices|OxyProvider|OxyAuthPrompt|SignInRequired|getSession|isAuthenticated|axios|createLinkedClient|\bfetch\b/.test(
      text,
    )
  )
    return;
  const path = relative(frontend, file).replaceAll('\\', '/');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const identify = importsOf(source);
  function error(node, rule, detail) {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    problems.push(`[${rule}] ${path}:${line + 1} ${detail}`);
  }
  function visit(node) {
    if (ts.isNewExpression(node) && identify(node.expression).name === 'OxyServices') {
      if (path !== 'lib/oxyServices.ts' || identify(node.expression).module !== '@oxy.so/core')
        error(node, 'second-account', 'Use the shared Oxy services instance.');
      sessions++;
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = identify(node.tagName);
      if (tag.name === 'OxyProvider') {
        const prop = node.attributes.properties.find((p) => p.name?.text === 'oxyServices');
        if (
          path !== 'components/providers/AppProviders.tsx' ||
          tag.module !== '@oxy.so/services/ui/client' ||
          prop?.initializer?.expression?.text !== 'oxyServices'
        )
          error(
            node,
            'second-account',
            'OxyProvider belongs in AppProviders and receives oxyServices.',
          );
        providers++;
      }
      if (tag.name === 'OxyAuthPrompt') {
        if (tag.module !== '@oxy.so/services/ui/client' || !hasGuard(node, identify))
          error(
            node,
            'prompt-outside-gate',
            'Wait for isPrivateApiPending before checking !canUsePrivateApi.',
          );
        else guarded.add(path);
      }
      if (tag.name === 'SignInRequired' && tag.module?.endsWith('/SignInRequired'))
        guarded.add(path);
    }
    if (ts.isCallExpression(node)) {
      const callee = identify(node.expression);
      if (
        (ts.isPropertyAccessExpression(node.expression) || callee.module?.startsWith('@oxy.so/')) &&
        ['getSession', 'isAuthenticated'].includes(callee.name)
      )
        error(node, 'raw-session-state', 'Use useAuth() from Oxy Services.');
      if (
        callee.module === 'axios' &&
        ['create', 'default'].includes(callee.name) &&
        path !== client
      )
        error(node, 'anonymous-client', 'Use the shared Mention client.');
      if (callee.name === 'fetch' && node.arguments[0]) {
        const first = node.arguments[0];
        const value = ts.isTemplateExpression(first) ? first.head.text : first.text;
        const base = ts.isTemplateExpression(first) ? first.templateSpans[0]?.expression : first;
        if (
          /^https?:\/\/(?:api\.)?(?:mention\.org|oxy\.so|syra\.fm)(?:[/?#]|$)/i.test(value) ||
          ['API_URL', 'OXY_BASE_URL', 'SYRA_API_URL'].includes(identify(base).name)
        )
          error(node, 'anonymous-client', 'Use the shared API client for first-party requests.');
      }
      if (
        path === client &&
        callee.name === 'createLinkedClient' &&
        node.expression.expression?.text === 'oxyServices'
      )
        linked = true;
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

for (const path of files) inspect(path, await readFile(path, 'utf8'));
if (files.length < 200) problems.push('[vacuity] Expected at least 200 frontend sources.');
if (sessions !== 1 || providers !== 1)
  problems.push('[second-account] Expected one OxyServices and one OxyProvider.');
if (!linked)
  problems.push('[anonymous-client] Mention API must use oxyServices.createLinkedClient().');
if (!guarded.delete(gate) || guarded.size < 8)
  problems.push('[gate-unused] Expected SignInRequired and at least eight gated screens.');
if (problems.length) {
  for (const problem of problems) console.error(problem);
  process.exitCode = 1;
} else {
  console.log(
    `validate-frontend-session: ${files.length} sources, ${guarded.size} gated screens, one session`,
  );
}
