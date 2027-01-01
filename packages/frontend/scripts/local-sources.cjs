// Opt-in Expo development only. Read each manifest once per server, not per import.
const fs = require('node:fs');
const path = require('node:path');

function workspace(name, dir) {
  const root = path.resolve(dir);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (manifest.name !== name) throw new Error(`Expected ${name} at ${root}`);
  const entries = manifest.exports;
  const wildcards = Object.keys(entries).filter((key) => key.includes('*'));
  function source(request) {
    const key = '.' + request.slice(name.length);
    const wildcard = entries[key]
      ? undefined
      : wildcards.find((pattern) => {
          const [prefix, suffix] = pattern.split('*');
          return key.startsWith(prefix) && key.endsWith(suffix);
        });
    const entry = entries[wildcard ?? key]?.['react-native'];
    let target = typeof entry === 'string' ? entry : entry?.default;
    if (!target) return;
    if (wildcard) {
      const [prefix, suffix] = wildcard.split('*');
      target = target.replaceAll('*', key.slice(prefix.length, key.length - suffix.length));
    }
    const file = path.resolve(root, target);
    if (!file.startsWith(root + path.sep)) throw new Error(`Invalid workspace export ${request}`);
    // Metro picks the correct .web/.ios/.android implementation from sources.
    return file.replace(/\.[jt]sx?$/, '');
  }
  return { name, root, source };
}

function withLocalSources(config, project, env) {
  const packages = [
    ['@oxy.so/bloom', env.OXY_LOCAL_BLOOM_SOURCE],
    ['@oxy.so/services', env.OXY_LOCAL_SERVICES_SOURCE],
    ['@oxy.so/core', env.OXY_LOCAL_CORE_SOURCE],
  ]
    .filter(([, dir]) => dir)
    .map(([name, dir]) => workspace(name, dir));
  const checkout = env.OXY_LOCAL_PEABLE_SDK_SOURCE;
  const roots = packages.map((pkg) => pkg.root);
  if (checkout) {
    if (!fs.existsSync(path.join(checkout, 'src/ui/index.ts')))
      throw new Error('Missing Peable checkout SDK');
    roots.push(path.resolve(checkout));
  }
  if (!roots.length) throw new Error('Set a local package source for Metro');
  const core = packages.find((pkg) => pkg.name === '@oxy.so/core');
  config.watchFolders = [...new Set([...config.watchFolders, ...roots])];
  const escaped = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  config.resolver.blockList = [
    ...[].concat(config.resolver.blockList || []),
    ...roots.flatMap((root) =>
      [
        'node_modules',
        '.git',
        '.local',
        '.worktrees',
        'lib',
        '__tests__',
        ...(root === core?.root ? [] : ['dist']),
      ].map((folder) => new RegExp(`^${escaped(path.join(root, folder))}(?:[/\\\\]|$)`)),
    ),
  ];
  const parentResolve = config.resolver.resolveRequest;
  const appOrigin = path.join(project, 'package.json');
  const sourceRoots = roots.map((root) => root + path.sep);
  config.resolver.resolveRequest = (context, moduleName, platform) => {
    const resolve = parentResolve || context.resolveRequest;
    if (checkout && moduleName === '@peable.to/sdk/checkout') {
      return resolve(context, path.resolve(checkout, 'src/checkout.ts'), platform);
    }
    if (checkout && moduleName === '@peable.to/sdk/checkout/ui') {
      return resolve(context, path.resolve(checkout, 'src/ui/index.ts'), platform);
    }
    const pkg = packages.find(
      ({ name }) => moduleName === name || moduleName.startsWith(name + '/'),
    );
    const file = pkg?.source(moduleName);
    if (file) return resolve(context, file, platform);
    // Resolve peers (including React and worklets) exactly once, at the app.
    const external = sourceRoots.some((root) => context.originModulePath.startsWith(root));
    const bare = !moduleName.startsWith('.') && !path.isAbsolute(moduleName);
    return resolve(
      external && bare ? { ...context, originModulePath: appOrigin } : context,
      moduleName,
      platform,
    );
  };
}

module.exports = { withLocalSources };
