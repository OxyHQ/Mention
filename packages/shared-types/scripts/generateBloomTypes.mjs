// Writes the shared wire types as Codable `.bloom` (`Sources/MentionTypes/`), the module
// Mention's `.bloom` code imports (`import MentionTypes`) on the web and on Kotlin, where an app
// module cannot import TypeScript.
//
// Phase A (now): `src/*.ts` stays the source. This script reads it through tsc's checker
// (`extends`, `typeof X[number]` and aliases resolved) and writes one `.bloom` per source file;
// `--check` (run by `lint`) fails when the committed `.bloom` is not what it writes. Phase B
// flips it: the `.bloom` becomes the source and bloomc writes the TS (owner, 2026-12-01).
//
// usage: node scripts/generateBloomTypes.mjs [--check] [--verbose]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');
const verbose = process.argv.includes('--verbose');
const target = path.join(pkg, 'Sources', 'MentionTypes');
const outDir = check ? fs.mkdtempSync(path.join(os.tmpdir(), 'mention-types-')) : target;

/** What Mention's `.bloom` code reads from this package: these and everything they reach. */
const ROOTS = [
  'applePodcastCollectionId',
  'AvatarIdentitySummary',
  'CLIPS_MIN_HEIGHT_TO_WIDTH',
  'CASHTAG_REGISTRY',
  'CommerceReference',
  'CommunityBan',
  'CommunityNoteRating',
  'CommunityNoteSummary',
  'COMMUNITY_POST_TITLE_MAX_LENGTH',
  'CreateMembershipContentRequest',
  'CreateMentionJobRequest',
  'CurrencyCode',
  'CURRENCY_CODES',
  'CustomFeedListResponse',
  'externalEmbedLabels',
  'EXTERNAL_EMBED_SOURCES',
  'FaircoinHistoryRange',
  'FaircoinHistoryResponse',
  'FaircoinMarketResponse',
  'FeedInterstitialSlot',
  'FeedPostSlice',
  'FeedType',
  'getEventUrl',
  'getHomiioCaseUrl',
  'HydratedPost',
  'HydratedPostSummary',
  // What the homepage says, which the app draws for a signed-out reader as the server writes it (`seo.ts`).
  'HOME_PAGE_COPY',
  'HOME_PAGE_VARIANTS',
  'LaneDisplayMode',
  'Lane',
  'MAX_COMMERCE_ATTACHMENTS',
  'MAX_POST_COLLABORATORS',
  'MAX_POST_TEXT_LENGTH',
  'MediaItem',
  'MEDIA_VARIANT_AVATAR_LG',
  'MEDIA_VARIANT_AVATAR',
  'MEDIA_VARIANT_BANNER',
  'MembershipBenefit',
  'MembershipCommunity',
  'MembershipContent',
  'MembershipLandingResponse',
  'MembershipTier',
  'MentionJobApplication',
  'MENTION_JOB_APPLICATION_STATUSES',
  'MentionJobApplicationStatus',
  'MENTION_JOB_ELIGIBLE_EMPLOYER_KINDS',
  'MentionJobPosting',
  'MentionJobStatus',
  'MutedLane',
  'PollDetail',
  'PollResults',
  'PostJobContent',
  'PostPodcastContent',
  'PostUser',
  'PostVisibility',
  'PRESET_FEEDS',
  'PrivateMentionConversation',
  'RemoteProfileMove',
  'ReplyFeedItem',
  'StoryTrayResponse',
  'StoryUserResponse',
  'CreateStoryRequest',
  'CreateStoryResponse',
  'StoryViewersResponse',
  'StoryReplyResponse',
  'StoryPeopleResponse',
  'MAX_STORY_TEXT_LENGTH',
  'MAX_STORY_OVERLAYS',
  // A person's story archive and highlights.
  'StoryArchiveResponse',
  'StoryHighlightsResponse',
  'StoryHighlightResponse',
  'CreateStoryHighlightRequest',
  'UpdateStoryHighlightRequest',
  'MAX_STORY_HIGHLIGHT_ITEMS',
  'MAX_STORY_HIGHLIGHT_TITLE_LENGTH',
  // Story stickers: the editor's limits, a single story, the stickers' acts and the author's responses.
  'StoryResponse',
  'StoryVoteRequest',
  'StorySlideRequest',
  'StoryAnswerRequest',
  'StoryStickerStateResponse',
  'StoryStickerResponsesResponse',
  'StoryAddYoursResponse',
  'StoryStickerEvent',
  'STORY_STICKER_EVENT',
  'STORY_LAYER_MIN_SCALE',
  'STORY_LAYER_MAX_SCALE',
  'STORY_POLL_MIN_OPTIONS',
  'STORY_POLL_MAX_OPTIONS',
  'MAX_STORY_POLL_OPTION_LENGTH',
  'MAX_STORY_ANSWER_LENGTH',
  'MAX_STORY_DRAWING_STROKES',
  'MAX_STORY_DRAWING_POINTS',
  'UpdateMentionJobRequest',
  // Watch history and playlists (`watch.ts`).
  'AddPlaylistItemRequest',
  'CreatePlaylistRequest',
  'MAX_PLAYLIST_DESCRIPTION_LENGTH',
  'MAX_PLAYLIST_ITEMS',
  'MAX_PLAYLIST_TITLE_LENGTH',
  'PlaylistDetailResponse',
  'PlaylistListResponse',
  'PlaylistResponse',
  'PlaylistsContainingPostResponse',
  'ReorderPlaylistItemsRequest',
  'UpdatePlaylistRequest',
  'UpdateWatchPositionRequest',
  'UpdateWatchPositionResponse',
  'WATCH_LATER_PLAYLIST_ID',
  'WatchHistoryPage',
  'FilmCatalogResponse',
  'RESERVED_WATCH_SLUGS',
  'WATCH_CATALOG_CATEGORIES',
  'CatalogFilmDetail',
  'FilmBlockedResponse',
  'FilmSearchResponse',
  'FilmSubtitle',
  'FilmArtworkEventRequest',
  'WatchHistorySettings',
  'WatchPositionsResponse',
];

/** The constant lists of records written as Bloom data (`constText`), not left in TS. */
const RECORD_LISTS = new Set(['CASHTAG_REGISTRY', 'HOME_PAGE_COPY', 'HOME_PAGE_VARIANTS']);

const src = path.join(pkg, 'src');
const program = ts.createProgram([path.join(src, 'index.ts')], {
  strict: true,
  target: ts.ScriptTarget.ES2020,
  module: ts.ModuleKind.CommonJS,
  moduleResolution: ts.ModuleResolutionKind.Node10,
  skipLibCheck: true,
  noEmit: true,
});
const checker = program.getTypeChecker();
const ours = (sf) =>
  sf && path.resolve(sf.fileName).startsWith(path.resolve(src) + path.sep) && !sf.isDeclarationFile;

// Every exported declaration of the package, by name.
const decls = new Map();
for (const sf of program.getSourceFiles()) {
  if (!ours(sf)) continue;
  for (const s of sf.statements) {
    if (!s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isEnumDeclaration(s))
      decls.set(s.name.text, s);
    else if (ts.isVariableStatement(s))
      for (const d of s.declarationList.declarations)
        if (ts.isIdentifier(d.name)) decls.set(d.name.text, d);
  }
}

const KEYWORDS = new Set([
  'public',
  'private',
  'default',
  'case',
  'enum',
  'struct',
  'let',
  'var',
  'func',
  'if',
  'else',
  'switch',
  'for',
  'in',
  'while',
  'return',
  'true',
  'false',
  'none',
  'self',
  'import',
  'extension',
  'protocol',
  'static',
  'init',
  'internal',
  'some',
  'any',
  'is',
  'as',
  'try',
  'throw',
  'throws',
  'await',
  'async',
  'where',
  'guard',
  'do',
  'catch',
  'break',
  'continue',
  'repeat',
  'defer',
  'operator',
  'Type',
  'new',
  'class',
  'super',
]);
// Kotlin's modifier and soft keywords, which kotlinc does not take bare as an enum entry
// (`contract`, `external`): a case named by one is renamed, its raw value kept (until bloom-native
// escapes them).
const KOTLIN_ENTRY_WORDS = new Set([
  'abstract',
  'actual',
  'annotation',
  'by',
  'companion',
  'const',
  'constructor',
  'contract',
  'crossinline',
  'data',
  'delegate',
  'dynamic',
  'expect',
  'external',
  'field',
  'file',
  'final',
  'finally',
  'get',
  'infix',
  'init',
  'inline',
  'inner',
  'internal',
  'lateinit',
  'noinline',
  'open',
  'operator',
  'out',
  'override',
  'param',
  'property',
  'protected',
  'receiver',
  'reified',
  'sealed',
  'set',
  'setparam',
  'suspend',
  'tailrec',
  'value',
  'vararg',
  'where',
]);
const todo = [];
const wanted = [];
const seen = new Set();
const want = (name) => {
  if (!decls.has(name) || seen.has(name)) return;
  seen.add(name);
  wanted.push(name);
};
const caseName = (raw) => {
  let n = String(raw).replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ''));
  if (!n) n = 'empty';
  if (/^[0-9]/.test(n)) n = `v${n}`;
  n = n[0].toLowerCase() + n.slice(1);
  return KEYWORDS.has(n) || KOTLIN_ENTRY_WORDS.has(n) ? `${n}Case` : n;
};
const fieldName = (n) => (KEYWORDS.has(n) ? `${n}_` : n);
const INT_FIELD =
  /(^|[a-z])(count|Count|total|Total)s?$|Count$|[a-z]Index$|^(limit|page|position|rank|index|order|version|attempts)$/;

const literalCases = (type) => {
  const parts = type.isUnion() ? type.types : [type];
  const values = [];
  for (const p of parts) {
    if (p.isStringLiteral()) values.push(p.value);
    else if (p.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) continue;
    else return null;
  }
  if (!values.length) return null;
  // A declared union's cases in the order it is written: the checker's order follows type
  // creation, so an unrelated change would reorder `allCases`.
  const node = type.aliasSymbol?.declarations?.[0]?.type;
  if (node && ts.isUnionTypeNode(node)) {
    const written = node.types
      .filter((t) => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal))
      .map((t) => t.literal.text);
    if (written.length === values.length && written.every((v) => values.includes(v)))
      return written;
  }
  return values;
};

// Inline string-literal unions become their own enums, named after the struct and field.
const inlineEnums = new Map();

function bloomType(type, ctx) {
  const optional =
    type.isUnion() &&
    type.types.some((t) => t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null));
  const nullable = type.isUnion() && type.types.some((t) => t.flags & ts.TypeFlags.Null);
  const base = optional ? checker.getNonNullableType(type) : type;
  return { text: inner(base, ctx), optional, nullable };
}

function aliasName(type) {
  const sym = type.aliasSymbol || type.getSymbol();
  if (!sym) return null;
  const d = sym.declarations?.[0];
  if (!d || !ours(d.getSourceFile())) return null;
  const name = sym.getName();
  return decls.has(name) ? name : null;
}

function inner(type, ctx) {
  const f = type.flags;
  if (f & ts.TypeFlags.String || f & ts.TypeFlags.TemplateLiteral) return 'String';
  if (f & ts.TypeFlags.Number) return INT_FIELD.test(ctx.field) ? 'Int' : 'Double';
  if (f & ts.TypeFlags.Boolean || f & ts.TypeFlags.BooleanLiteral) return 'Bool';
  if (f & (ts.TypeFlags.Unknown | ts.TypeFlags.Any)) return 'JSONValue';
  if (type.isNumberLiteral()) return 'Double';
  const named = aliasName(type);
  const cases = literalCases(type);
  // A union of strings in a type an external package owns (clarity's evidence `source`, document
  // type and status): its values grow without us, and a closed enum would fail a whole post on a new
  // one (live `source: "readability"`). It stays an open `String`. (Mention's own enums and a shared
  // alias such as Oxy's AccountKind stay enums, so a Bloom value is still a TS one: `@unknownCase`.)
  if (cases && ctx.file === path.join(src, 'external.ts')) {
    todo.push(`${ctx.owner}.${ctx.field}: an external union of strings, an open String`);
    return 'String';
  }
  if (cases) {
    if (named) {
      want(named);
      return named;
    }
    const n = ctx.owner + ctx.field[0].toUpperCase() + ctx.field.slice(1);
    // A union written out that is also a declared alias of the same cases: the alias.
    for (const [dn, dd] of decls) {
      if (!ts.isTypeAliasDeclaration(dd)) continue;
      const dc = literalCases(checker.getTypeAtLocation(dd.name));
      if (dc && dc.length === cases.length && dc.every((c, i) => c === cases[i])) {
        want(dn);
        return dn;
      }
    }
    inlineEnums.set(n, { cases, file: ctx.file });
    return n;
  }
  // A fixed tuple of 2 to 4 required elements (`[number, number]`): Bloom's Codable tuple, a JSON
  // array of that length (Bloom #1441); TS's labels (`[lng: number, lat: number]`) stay its labels.
  if (checker.isTupleType(type)) {
    const target = type.target ?? type;
    const elements = checker.getTypeArguments(type);
    const flags = target.elementFlags ?? [];
    if (
      elements.length >= 2 &&
      elements.length <= 4 &&
      flags.every((f) => f & ts.ElementFlags.Required)
    ) {
      const labels = target.labeledElementDeclarations;
      const parts = elements.map((e, i) => {
        const text = bloomType(e, { ...ctx, field: `${ctx.field}${i}` }).text;
        const label = labels?.[i]?.name?.getText();
        return label ? `${label}: ${text}` : text;
      });
      return `(${parts.join(', ')})`;
    }
  }
  if (checker.isArrayType(type) || checker.isTupleType(type)) {
    const arg = checker.getTypeArguments(type)[0];
    return arg ? `[${bloomType(arg, ctx).text}]` : '[JSONValue]';
  }
  if (
    named &&
    (type.getSymbol()?.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeLiteral) ||
      type.aliasSymbol)
  ) {
    const decl = decls.get(named);
    if (decl && (ts.isInterfaceDeclaration(decl) || ts.isTypeAliasDeclaration(decl))) {
      want(named);
      return named;
    }
  }
  if (type.getSymbol()?.getName() === 'Date') {
    todo.push(`${ctx.owner}.${ctx.field}: Date (a string on the wire)`);
    return 'String';
  }
  const index = checker.getIndexInfosOfType(type);
  if (index.length && checker.getPropertiesOfType(type).length === 0) {
    return `[String: ${bloomType(index[0].type, ctx).text}]`;
  }
  if (type.isUnion()) {
    todo.push(`${ctx.owner}.${ctx.field}: a union (${checker.typeToString(type).slice(0, 80)})`);
    return 'JSONValue';
  }
  if (type.getSymbol() && !ours(type.getSymbol().declarations?.[0]?.getSourceFile())) {
    const sym = type.aliasSymbol || type.getSymbol();
    const n = sym.getName();
    const from = sym.declarations?.[0]?.getSourceFile().fileName.replace(/.*node_modules\//, '');
    if (['Pick', 'Omit', 'Partial', 'Required', 'Readonly'].includes(n)) {
      const an = ctx.owner + ctx.field[0].toUpperCase() + ctx.field.slice(1);
      structs.set(an, {
        type,
        file: ctx.file,
        doc: `/// TS: \`${checker.typeToString(type).slice(0, 100)}\`.\n`,
      });
      return an;
    }
    if (
      f & ts.TypeFlags.Object &&
      checker.getPropertiesOfType(type).length &&
      /^[A-Z][A-Za-z0-9]*$/.test(n) &&
      !decls.has(n)
    ) {
      if (!structs.has(n)) {
        structs.set(n, {
          type,
          file: path.join(src, 'external.ts'),
          doc: `/// \`${n}\` of ${from}: until its owner's Bloom module exists.\n`,
        });
        todo.push(`${n}: external (${from}), written in External.bloom`);
      }
      return n;
    }
    todo.push(
      `${ctx.owner}.${ctx.field}: an external type (${checker.typeToString(type).slice(0, 80)})`,
    );
    return 'JSONValue';
  }
  if (f & ts.TypeFlags.Object && checker.getPropertiesOfType(type).length) {
    // An anonymous object: its own struct.
    const n = ctx.owner + ctx.field[0].toUpperCase() + ctx.field.slice(1);
    structs.set(n, { type, file: ctx.file, doc: '' });
    return n;
  }
  todo.push(`${ctx.owner}.${ctx.field}: ${checker.typeToString(type).slice(0, 80)}`);
  return 'JSONValue';
}

const structs = new Map();
const doc = (node) => {
  const text = ts
    .getJSDocCommentsAndTags(node)
    .map((d) => (typeof d.comment === 'string' ? d.comment : ''))
    .join(' ')
    .trim();
  return text
    ? `${text
        .split('\n')
        .map((l) => `/// ${l.trim()}`)
        .join('\n')}\n`
    : '';
};

function structText(name, type, file, docText) {
  const lines = [];
  for (const prop of checker.getPropertiesOfType(type)) {
    const decl = prop.valueDeclaration || prop.declarations?.[0];
    const pt = checker.getTypeOfSymbolAtLocation(prop, decl || program.getSourceFile(file));
    if (pt.getCallSignatures().length) continue;
    const ctx = { owner: name, field: prop.getName(), file };
    const { text, optional, nullable } = bloomType(pt, ctx);
    const opt = optional || prop.flags & ts.SymbolFlags.Optional;
    const fdoc = decl ? doc(decl).replace(/^/gm, '  ') : '';
    const fname = fieldName(prop.getName());
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(prop.getName())) {
      todo.push(`${name}.${prop.getName()}: not a Bloom name`);
      continue;
    }
    if (fname !== prop.getName())
      todo.push(`${name}.${prop.getName()}: renamed ${fname} (a keyword; needs a coding key)`);
    // `null` on the wire (TS `T | null`) is `@jsNull` (core27 ruling 11, Bloom #1385): `none` reads
    // and writes `null`, and its TS reading is `T | null`. JSNULL=0 writes the old comment mark.
    const jsNull = nullable && process.env.JSNULL !== '0';
    const mark = nullable && !jsNull ? ' // null on the wire' : '';
    if (/\bJSONValue\b/.test(text)) {
      // No codec for an untyped value yet: left out until `JSONValue` is Codable.
      lines.push(
        `  // \`${prop.getName()}\` (TS \`${checker.typeToString(pt).slice(0, 60)}\`) is left out until JSONValue is Codable.`,
      );
      continue;
    }
    // TS `x: T | null` (required, never undefined) is a required `T?` with no default: its TS
    // reading is `x: T | null`, not `x?: T | null`.
    const canBeUndefined =
      prop.flags & ts.SymbolFlags.Optional ||
      (pt.isUnion() && pt.types.some((t) => t.flags & ts.TypeFlags.Undefined));
    const opt$ = !opt ? '' : jsNull && !canBeUndefined ? '?' : '? = none';
    // A required field whose type is one boolean literal (`paidSubscriptionsAvailable: false`): a
    // fixed `let` with that literal (Bloom #1446), whose TS type is the literal and which no caller
    // sets.
    if (!opt && pt.flags & ts.TypeFlags.BooleanLiteral) {
      lines.push(`${fdoc}  public let ${fname} = ${checker.typeToString(pt)}`);
      continue;
    }
    lines.push(`${fdoc}  ${jsNull ? '@jsNull ' : ''}public var ${fname}: ${text}${opt$}${mark}`);
  }
  // A string index signature beside the fields (`[key: string]: unknown`): the other keys, kept as
  // they came (Bloom #1444's `@rest`), so a TS value of the type passes as the struct.
  const index = checker
    .getIndexInfosOfType(type)
    .find((i) => i.keyType.flags & ts.TypeFlags.String);
  if (index && index.type.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any)) {
    const taken = new Set(checker.getPropertiesOfType(type).map((p) => p.getName()));
    const rest = ['extra', 'otherKeys', 'restKeys'].find((n) => !taken.has(n));
    lines.push(
      `  /// The object's other keys, as they came.\n  @rest public let ${rest}: [String: JSONValue] = [:]`,
    );
  }
  return `${docText}public struct ${name}: ${conformances(lines)} {\n${lines.join('\n')}\n}\n`;
}

// A union of object types as one struct: a field every member requires stays required, the rest
// are optional, and a discriminant's literal values become one enum.
function unionText(name, type, file, docText) {
  const members = type.types.filter(
    (t) => !(t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)),
  );
  const fields = new Map();
  for (const m of members) {
    for (const prop of checker.getPropertiesOfType(m)) {
      const decl = prop.valueDeclaration || prop.declarations?.[0];
      const pt = checker.getTypeOfSymbolAtLocation(prop, decl);
      if (
        pt.flags & (ts.TypeFlags.Never | ts.TypeFlags.Undefined) ||
        (pt.isUnion() &&
          pt.types.every((x) => x.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Never)))
      )
        continue;
      const f = fields.get(prop.getName()) || { types: [], count: 0, optional: false };
      f.types.push(pt);
      f.count++;
      if (prop.flags & ts.SymbolFlags.Optional) f.optional = true;
      fields.set(prop.getName(), f);
    }
  }
  const lines = [];
  for (const [field, f] of fields) {
    const lits = f.types.map(literalCases);
    let text;
    if (lits.every(Boolean)) {
      const cases = [...new Set(lits.flat())];
      text = name + field[0].toUpperCase() + field.slice(1);
      inlineEnums.set(text, { cases, file });
    } else text = bloomType(f.types[0], { owner: name, field, file }).text;
    const opt = f.optional || f.count < members.length;
    lines.push(`  public var ${fieldName(field)}: ${text}${opt ? '? = none' : ''}`);
  }
  return `${docText}public struct ${name}: ${conformances(lines)} {\n${lines.join('\n')}\n}\n`;
}

// A struct with a required `id` is `Identifiable`: a list of it (Kotlin's VirtualList) needs no wrapper.
function conformances(lines) {
  return lines.some((l) => /^\s*(@jsNull )?public var id: [^?]*$/.test(l.split(' //')[0]))
    ? 'Codable, Identifiable'
    : 'Codable';
}

// A wire enum is open (core28's ruling A, Bloom's `@unknownCase(other)`): a value an older build
// does not list decodes as `.other` instead of failing the whole object (Bloom #1461).
// UNKNOWN_CASE=0 leaves every enum closed.
function openEnum(name, body, raws, docText) {
  if (process.env.UNKNOWN_CASE === '0') {
    return `${docText}public enum ${name}: String, Codable, CaseIterable {\n${body}\n}\n`;
  }
  // The unknown case is the enum's own (core31's ruling A: its TS union and allCases leave it
  // out), so it never takes a raw value or a name a real case has: `other` when free, else
  // `unknown` (FeedCategory and MentionJobEmploymentType list a real "other").
  const names = body
    .split('\n')
    .map((l) => l.match(/^\s*case (\w+)/)?.[1])
    .filter(Boolean);
  const unknown = ['other', 'unknown', 'unknownValue'].find(
    (n) => !raws.includes(n) && !names.includes(n),
  );
  if (!unknown) {
    todo.push(`${name}: no free name for its unknown case (left closed)`);
    return `${docText}public enum ${name}: String, Codable, CaseIterable {\n${body}\n}\n`;
  }
  return `${docText}@unknownCase(${unknown}) public enum ${name}: String, Codable, CaseIterable {\n${body}\n  case ${unknown}\n}\n`;
}

function enumText(name, cases, docText) {
  const body = cases
    .map((c) => (caseName(c) === c ? `  case ${c}` : `  case ${caseName(c)} = "${c}"`))
    .join('\n');
  return openEnum(name, body, cases, docText);
}

function constText(name, decl) {
  const init = decl.initializer;
  const unwrap = (e) =>
    ts.isAsExpression(e) || ts.isSatisfiesExpression?.(e) ? unwrap(e.expression) : e;
  const e = init && unwrap(init);
  if (!e) return null;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e))
    return `public let ${name} = "${e.text}"\n`;
  if (ts.isNumericLiteral(e)) return `public let ${name} = ${e.text}\n`;
  if (ts.isArrayLiteralExpression(e) && e.elements.every((x) => ts.isStringLiteral(x))) {
    return `public let ${name}: [String] = [${e.elements.map((x) => `"${x.text}"`).join(', ')}]\n`;
  }
  // A list of records of a declared interface (`CASHTAG_REGISTRY: CashtagDefinition[]`): data the app reads as the server
  // does, each record the struct's memberwise init, its fields in the struct's order. Only the lists named in
  // RECORD_LISTS: another (`PRESET_FEEDS`) stays TS while the app keeps its own.
  const element =
    decl.type && ts.isArrayTypeNode(decl.type) && ts.isTypeReferenceNode(decl.type.elementType)
      ? decl.type.elementType.typeName.getText()
      : null;
  if (
    RECORD_LISTS.has(name) &&
    element &&
    decls.has(element) &&
    ts.isArrayLiteralExpression(e) &&
    e.elements.every((x) => ts.isObjectLiteralExpression(x))
  ) {
    const literal = (v) => {
      if (ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v))
        return JSON.stringify(v.text);
      if (ts.isNumericLiteral(v)) return v.text;
      if (v.kind === ts.SyntaxKind.TrueKeyword) return 'true';
      if (v.kind === ts.SyntaxKind.FalseKeyword) return 'false';
      if (ts.isArrayLiteralExpression(v)) {
        const items = v.elements.map(literal);
        return items.includes(null) ? null : `[${items.join(', ')}]`;
      }
      // A constant's name stands for its value.
      if (ts.isIdentifier(v)) {
        const value = checker.getSymbolAtLocation(v)?.valueDeclaration?.initializer;
        return value ? literal(value) : null;
      }
      // A record inside a record, of the interface the field declares.
      if (ts.isObjectLiteralExpression(v)) {
        const nested = checker.getContextualType(v)?.getSymbol()?.getName();
        return nested && decls.has(nested) ? record(nested, v) : null;
      }
      return null;
    };
    const record = (type, value) => {
      const fields = new Map();
      for (const p of value.properties) {
        if (!ts.isPropertyAssignment(p)) return null;
        const text = literal(p.initializer);
        if (text === null) return null;
        fields.set(p.name.getText(), text);
      }
      const order = checker
        .getPropertiesOfType(checker.getTypeAtLocation(decls.get(type).name))
        .map((p) => p.getName());
      const args = order
        .filter((f) => fields.has(f))
        .map((f) => `${fieldName(f)}: ${fields.get(f)}`);
      want(type);
      return `${type}(${args.join(', ')})`;
    };
    const records = [];
    for (const value of e.elements) {
      const text = record(element, value);
      if (text === null) return null;
      records.push(`  ${text},`);
    }
    return `public let ${name}: [${element}] = [\n${records.join('\n')}\n]\n`;
  }
  return null;
}

// Roots: the names given, or every exported declaration.
for (const n of ROOTS) want(n);

const out = new Map(); // file → [text]
const emit = (file, text) => {
  const key = path.relative(src, file).replace(/\.ts$/, '');
  if (!out.has(key)) out.set(key, []);
  out.get(key).push(text);
};
for (let i = 0; i < wanted.length; i++) {
  const name = wanted[i];
  const decl = decls.get(name);
  const file = decl.getSourceFile().fileName;
  const d = doc(ts.isVariableDeclaration(decl) ? decl.parent.parent : decl);
  if (ts.isVariableDeclaration(decl)) {
    const t = constText(name, decl);
    if (t) emit(file, d + t);
    else todo.push(`${name}: a const that is not a literal (stays TS)`);
    continue;
  }
  if (ts.isEnumDeclaration(decl)) {
    // A TS enum keeps its member names (`case TEXT = "text"`): the backend reads `PostType.TEXT`.
    const body = decl.members
      .map((m) => {
        const raw =
          m.initializer && ts.isStringLiteral(m.initializer)
            ? m.initializer.text
            : m.name.getText();
        const n = m.name.getText();
        return n === raw ? `  case ${n}` : `  case ${KEYWORDS.has(n) ? `${n}Case` : n} = "${raw}"`;
      })
      .join('\n');
    const raws = decl.members.map((m) =>
      m.initializer && ts.isStringLiteral(m.initializer) ? m.initializer.text : m.name.getText(),
    );
    emit(file, openEnum(name, body, raws, d));
    continue;
  }
  const type = checker.getTypeAtLocation(decl.name);
  if (ts.isTypeAliasDeclaration(decl) && decl.typeParameters) {
    todo.push(`${name}: generic (stays TS)`);
    continue;
  }
  const cases = literalCases(type);
  if (cases) {
    emit(file, enumText(name, cases, d));
    continue;
  }
  if (type.isUnion()) {
    todo.push(
      `${name}: a union of objects, merged into one struct (curate: core27's tagged-union enum)`,
    );
    emit(
      file,
      unionText(
        name,
        type,
        file,
        `${d}/// TODO(dets1): in TS a union, \`${checker.typeToString(type).slice(0, 140)}\`; merged until the tagged-union enum.\n`,
      ),
    );
    continue;
  }
  if (ts.isTypeAliasDeclaration(decl) && !(type.flags & ts.TypeFlags.Object)) {
    const t = bloomType(type, { owner: name, field: 'value', file }).text;
    emit(file, `${d}public typealias ${name} = ${t}\n`);
    continue;
  }
  emit(file, structText(name, type, file, d));
  // Anonymous structs found while writing it.
  for (let again = true; again; ) {
    again = false;
    for (const [n, s] of structs) {
      if (s.done) continue;
      s.done = again = true;
      emit(s.file, structText(n, s.type, s.file, s.doc));
    }
  }
}
for (const [n, e] of inlineEnums) emit(e.file, enumText(n, e.cases, ''));

if (!check) fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
for (const [key, texts] of out) {
  const file = path.join(
    outDir,
    `${key
      .split('/')
      .map((p) => p[0].toUpperCase() + p.slice(1))
      .join('')}.bloom`,
  );
  const origin =
    key === 'external' ? "the external packages' types they reach" : `\`src/${key}.ts\``;
  const head = `// Generated from ${origin} by scripts/generateBloomTypes.mjs: do not edit.\n\n`;
  fs.writeFileSync(file, head + texts.join('\n'));
}
if (verbose) console.error([...new Set(todo)].join('\n'));
if (check) {
  const names = (dir) =>
    fs.existsSync(dir)
      ? fs
          .readdirSync(dir)
          .filter((f) => f.endsWith('.bloom'))
          .sort()
      : [];
  const stale = [...new Set([...names(target), ...names(outDir)])].filter(
    (f) =>
      !fs.existsSync(path.join(target, f)) ||
      !fs.existsSync(path.join(outDir, f)) ||
      fs.readFileSync(path.join(target, f), 'utf8') !==
        fs.readFileSync(path.join(outDir, f), 'utf8'),
  );
  fs.rmSync(outDir, { recursive: true, force: true });
  if (stale.length) {
    console.error(
      `Sources/MentionTypes is not what src/ writes (${stale.join(', ')}): run \`bun run generate:bloom-types\``,
    );
    process.exit(1);
  }
  console.log(`Sources/MentionTypes is current (${wanted.length} declarations)`);
} else {
  console.log(`wrote ${out.size} files, ${wanted.length} declarations`);
}
