import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { describe, test } from 'node:test';
import { loadProject, UsageGraph } from '../src/index.ts';
import { app, pkg } from './helpers.ts';

/**
 * Differential test of import resolution: byakugan against TypeScript. Each project below runs
 * through `tsc --traceResolution` once, and every import a project file makes is resolved again
 * with the resolver the graph uses (`UsageGraph#resolver`). TypeScript 7 has no JS API, so the
 * trace is the only way in. It also removed `baseUrl` and `moduleResolution` node10 and classic,
 * so those cases have no counterpart here.
 *
 * byakugan returns every file an import can mean across its condition sets (browser, node,
 * require, react-server) and wants runtime files, while tsc returns one file, often a
 * declaration. So the rules, checked in `classify`, are:
 *
 * 1. Same file: tsc's file is one of byakugan's files. Extra files on byakugan's side are fine,
 *    they only over-approximate.
 * 2. Types for runtime: tsc's file is a declaration (`.d.ts`, `.d.mts`, `.d.cts`, `.d.css.ts`) or
 *    came through a `types` export condition or a `types`/`typings` field. Then
 *    a. in the importer's own package, reached by path, byakugan must have the runtime sibling
 *       with the same stem (`legacy.d.ts` -> `legacy.js`, `styles.d.css.ts` -> `styles.css`);
 *    b. through a `types` condition or field, or in another package, byakugan must have a
 *       runtime file of that package, with the same name for a subpath (`cond/icons/star`:
 *       `star.d.ts` and `star.js`). For `@types/x` that package is `x`; when `x` is not
 *       installed byakugan must resolve nothing, and the graph counts the `@types` version
 *       instead (`useTypesOnlyPackage`).
 * 3. Anything else is a mismatch: byakugan resolves nothing where tsc resolves a file (the graph
 *    would miss a file the app uses), resolves only other files, or resolves what tsc cannot.
 */

const TSC = join(import.meta.dirname, '../node_modules/typescript/bin/tsc');

const DECLARATION = /\.d\.([cm]?ts|[^.]+\.ts)$/;
const RUNTIME = /\.([cm]?[jt]sx?|json|css)$/;

interface Traced {
  specifier: string;
  from: string;
  file?: string;
  /** The trace went through the `types` condition or a `types`/`typings` field. */
  types: boolean;
}

/** Runs tsc once over `dir` and returns every resolution it traced. */
const traceTsc = (dir: string): Traced[] => {
  const run = spawnSync(process.execPath, [TSC, '-p', dir, '--traceResolution', '--listFilesOnly', '--singleThreaded'], { encoding: 'utf8', maxBuffer: 1 << 30 });
  if (run.error) throw run.error;
  const configError = /error TS5\d\d\d/.exec(run.stdout);
  if (configError) throw new Error(`tsc rejected the config:\n${run.stdout}`);
  const traced: Traced[] = [];
  let current: Traced | undefined;
  for (const line of run.stdout.split('\n')) {
    const start = /^======== Resolving module '(.+)' from '(.+)'\. ========$/.exec(line);
    if (start) {
      current = { specifier: start[1], from: realpathSync(start[2]), types: false };
      continue;
    }
    if (!current) continue;
    if (/^Resolved under condition 'types'\.$/.test(line) || /^'package\.json' has '(types|typings)' field/.test(line)) current.types = true;
    const done = /^======== Module name '(.+)' was (?:successfully resolved to '(.+?)'(?: with Package ID .*)?|not resolved)\. ========$/.exec(line);
    if (done) {
      assert.equal(done[1], current.specifier, `trace out of order at: ${line}`);
      if (done[2]) current.file = realpathSync(done[2]);
      traced.push(current);
      current = undefined;
    }
  }
  return traced;
};

const isFile = (path: string) => existsSync(path);

/** `star.d.ts`, `star.js` and `star.d.mts` -> `star`. */
const stemName = (file: string) => (DECLARATION.test(file) ? basename(file).replace(DECLARATION, '') : basename(file).replace(/\.[^.]+$/, ''));

type Verdict = { ok: true; rule: string } | { ok: false; reason: string };

/** The rules from the top of this file. `packageOf` returns the nearest named package.json's directory. */
const classify = (traced: Traced, ours: string[], packageOf: (file: string) => string | undefined): Verdict => {
  const { file } = traced;
  if (!file) return ours.length === 0 ? { ok: true, rule: 'both unresolved' } : { ok: false, reason: `tsc resolves nothing, byakugan resolves ${ours.join(', ')}` };
  if (ours.includes(file)) return { ok: true, rule: 'same file' };
  const declaration = DECLARATION.test(file);
  if (!declaration && !traced.types) return { ok: false, reason: ours.length === 0 ? 'byakugan resolves nothing' : `byakugan resolves ${ours.join(', ')}` };
  const runtime = ours.filter(f => !DECLARATION.test(f) && RUNTIME.test(f));
  const own = packageOf(file) === packageOf(traced.from);
  if (own && declaration && !traced.types) {
    // `x.d.ts` -> `x.js`, `x.d.mts` -> `x.mjs`, `styles.d.css.ts` -> `styles.css`.
    const m = /^(.*)\.d\.(?:([cm]?)ts|([^.]+)\.ts)$/.exec(file)!;
    const siblings = m[3] ? [`${m[1]}.${m[3]}`] : [`${m[1]}.${m[2]}js`, ...(m[2] ? [] : [`${m[1]}.jsx`])];
    const existing = siblings.filter(isFile);
    if (existing.length === 0) return { ok: false, reason: `no runtime sibling of ${file}, and byakugan resolves ${ours.join(', ') || 'nothing'}` };
    return existing.some(s => ours.includes(s))
      ? { ok: true, rule: 'declaration sibling' }
      : { ok: false, reason: `byakugan resolves ${ours.join(', ') || 'nothing'}, not ${existing.join(' or ')}` };
  }
  // Another package: `@types/x` describes `x`.
  const typesDir = /^(.*\/node_modules)\/@types\/([^/]+)\//.exec(file);
  let runtimeDir = packageOf(file);
  if (typesDir) {
    const name = typesDir[2].includes('__') ? `@${typesDir[2].replace('__', '/')}` : typesDir[2];
    runtimeDir = join(typesDir[1], name);
    if (!isFile(join(runtimeDir, 'package.json')))
      return ours.length === 0 ? { ok: true, rule: '@types only' } : { ok: false, reason: `only @types exists, byakugan resolves ${ours.join(', ')}` };
    runtimeDir = realpathSync(runtimeDir);
  }
  // A package root may name any file as its entry (`typings: index.d.ts`, `module: esm.js`), a
  // subpath must reach a file of the same name (`cond/icons/star` -> `star.d.ts` and `star.js`).
  const root = !/^[.#/]/.test(traced.specifier) && traced.specifier.split('/').length === (traced.specifier.startsWith('@') ? 2 : 1);
  return runtime.some(f => packageOf(f) === runtimeDir && (root || stemName(f) === stemName(file)))
    ? { ok: true, rule: 'runtime of the same package' }
    : { ok: false, reason: `byakugan resolves ${ours.join(', ') || 'nothing'}, no runtime file of ${runtimeDir}${root ? '' : ` named ${stemName(file)}`}` };
};

interface Case {
  files: Record<string, string | object>;
  /** Importer -> specifiers. Each becomes `import * as m<n> from '<specifier>'`. */
  imports: Record<string, string[]>;
  /** Symlinks to create, link path -> target, both relative to the project. */
  links?: Record<string, string>;
  /** Directory with the tsconfig.json tsc runs on and byakugan loads. Default: the project root. */
  root?: string;
}

const sourceOf = (specifiers: string[]) =>
  specifiers.map((s, i) => `import * as m${i} from '${s}';\n`).join('') + `export const all = [${specifiers.map((_, i) => `m${i}`).join(', ')}];\n`;

/** Builds the project, runs tsc once and compares each import. Returns the rules that matched, for coverage asserts. */
const compare = (c: Case): Map<string, string> => {
  const files: Record<string, string | object> = { ...c.files };
  for (const [importer, specifiers] of Object.entries(c.imports)) files[importer] = sourceOf(specifiers);
  const dir = app(files);
  for (const [at, target] of Object.entries(c.links ?? {})) {
    mkdirSync(dirname(join(dir, at)), { recursive: true });
    symlinkSync(relative(dirname(join(dir, at)), join(dir, target)), join(dir, at));
  }
  const root = join(dir, c.root ?? '');
  const resolver = new UsageGraph(loadProject({ cwd: root })).resolver;
  const packageOf = (file: string) => resolver.packageOf(file)?.dir;
  const traced = traceTsc(root).filter(t => !t.from.includes('/node_modules/'));
  const rules = new Map<string, string>();
  const failures: string[] = [];
  for (const [importer, specifiers] of Object.entries(c.imports)) {
    const from = join(dir, importer);
    for (const specifier of specifiers) {
      const t = traced.find(x => x.from === from && x.specifier === specifier);
      assert.ok(t, `tsc traced no resolution of '${specifier}' from ${importer} in ${dir}`);
      const ours = resolver.resolve(specifier, from).map(f => realpathSync(f));
      const verdict = classify(t, ours, packageOf);
      const label = `${importer}: '${specifier}' (tsc: ${t.file ? relative(dir, t.file) : 'unresolved'})`;
      if (verdict.ok) rules.set(`${importer} ${specifier}`, verdict.rule);
      else failures.push(`${label}: ${verdict.reason.split(`${dir}/`).join('')}`);
    }
  }
  assert.deepEqual(failures, []);
  return rules;
};

const counts = (rules: Map<string, string>) => {
  const out: Record<string, number> = {};
  for (const r of rules.values()) out[r] = (out[r] ?? 0) + 1;
  return out;
};

const CONDITIONAL = pkg(
  'cond',
  {
    exports: {
      '.': { types: './types/index.d.ts', import: './esm/index.mjs', require: './cjs/index.cjs', default: './esm/index.mjs' },
      './feature': { import: { types: './types/feature.d.mts', default: './esm/feature.mjs' }, require: { types: './types/feature.d.cts', default: './cjs/feature.cjs' } },
      './icons/*': { types: './types/icons/*.d.ts', default: './esm/icons/*.js' },
      './plain/*.js': './esm/plain/*.js',
      './package.json': './package.json',
    },
  },
  {
    'types/index.d.ts': 'export declare const a: 1;\n',
    'esm/index.mjs': 'export const a = 1;\n',
    'cjs/index.cjs': 'exports.a = 1;\n',
    'types/feature.d.mts': 'export declare const f: 1;\n',
    'types/feature.d.cts': 'export declare const f: 1;\n',
    'esm/feature.mjs': 'export const f = 1;\n',
    'cjs/feature.cjs': 'exports.f = 1;\n',
    'types/icons/star.d.ts': 'export declare const star: 1;\n',
    'esm/icons/star.js': 'export const star = 1;\n',
    'esm/plain/thing.js': 'export const thing = 1;\n',
  }
);

const PACKAGES = {
  ...CONDITIONAL,
  // Old style: `types` and `main` fields, no `exports`.
  ...pkg('fields', { main: './lib/index.js', types: './lib/index.d.ts' }, { 'lib/index.js': 'exports.x = 1;\n', 'lib/index.d.ts': 'export declare const x: 1;\n', 'lib/sub.js': 'exports.s = 1;\n', 'lib/sub.d.ts': 'export declare const s: 1;\n' }),
  // `typings` field and a `module` field byakugan prefers.
  ...pkg('typings', { main: './cjs.js', module: './esm.js', typings: './index.d.ts' }, { 'cjs.js': 'exports.t = 1;\n', 'esm.js': 'export const t = 1;\n', 'index.d.ts': 'export declare const t: 1;\n' }),
  // `typesVersions` points tsc to another directory.
  ...pkg('versioned', { main: './index.js', types: './index.d.ts', typesVersions: { '>=4.0': { '*': ['ts4/*'] } } }, { 'index.js': 'exports.v = 1;\n', 'sub.js': 'exports.w = 1;\n', 'ts4/index.d.ts': 'export declare const v: 1;\n', 'ts4/sub.d.ts': 'export declare const w: 1;\n' }),
  // Runtime package with its types in @types.
  ...pkg('untyped', { main: './index.js' }, { 'index.js': 'exports.u = 1;\n' }),
  ...pkg('@types/untyped', { types: './index.d.ts' }, { 'index.d.ts': 'export declare const u: 1;\n' }),
  // Scoped runtime package with @types/scope__name.
  ...pkg('@scope/plain', { main: './main.js' }, { 'main.js': 'exports.p = 1;\n' }),
  ...pkg('@types/scope__plain', { types: './index.d.ts' }, { 'index.d.ts': 'export declare const p: 1;\n' }),
  // Types with no runtime package: only `import type` can use it.
  ...pkg('@types/typesonly', { types: './index.d.ts' }, { 'index.d.ts': 'export interface T { t: 1 }\n' }),
  // A package that ships TypeScript sources.
  ...pkg('tssource', { exports: { '.': './src/index.ts' } }, { 'src/index.ts': 'export const s = 1;\n' }),
  // A JSON file through `exports`.
  ...pkg('jsondata', { exports: { './data.json': './data.json' } }, { 'data.json': '{ "d": 1 }\n' }),
};

describe('import resolution matches tsc', () => {
  test('moduleResolution bundler: files, extensions, paths, imports and packages', () => {
    const rules = compare({
      files: {
        'package.json': { name: 'app', private: true, type: 'module', imports: { '#internal/*': './src/internal/*.ts', '#config': { types: './src/config.d.ts', default: './src/config.js' } } },
        'byakugan.json': { entry: ['src/main.ts'] },
        'tsconfig.json': {
          compilerOptions: {
            module: 'preserve',
            moduleResolution: 'bundler',
            noEmit: true,
            allowJs: true,
            jsx: 'react-jsx',
            resolveJsonModule: true,
            allowImportingTsExtensions: true,
            allowArbitraryExtensions: true,
            types: [],
            paths: {
              '@/*': ['./src/*', './generated/*'],
              '~utils': ['./src/utils/index.ts'],
              'shared/*': ['./shared/*'],
              'lib-*': ['./libs/*/main.ts'],
            },
          },
          include: ['src'],
        },
        'src/rel.ts': 'export const r = 1;\n',
        'src/comp.tsx': 'export const C = () => null;\n',
        'src/dir/index.ts': 'export const d = 1;\n',
        'src/jsdir/index.js': 'export const d = 1;\n',
        'src/pkgdir/package.json': { main: './lib/entry.js' },
        'src/pkgdir/lib/entry.ts': 'export const e = 1;\n',
        'src/typed/package.json': { name: 'typed-local', main: './index.js', types: './index.d.ts' },
        'src/typed/index.js': 'export const t = 1;\n',
        'src/typed/index.d.ts': 'export declare const t: 1;\n',
        'src/legacy.js': 'export const l = 1;\n',
        'src/legacy.d.ts': 'export declare const l: 1;\n',
        'src/mod.mts': 'export const m = 1;\n',
        'src/cmod.cts': 'export const c = 1;\n',
        // Compiled output beside its source: tsc takes `both.ts` for `./both.js`.
        'src/both.ts': 'export const b = 1;\n',
        'src/both.js': 'export const b = 1;\n',
        'src/both.mts': 'export const b = 1;\n',
        'src/both.mjs': 'export const b = 1;\n',
        'src/view.jsx': 'export const V = () => null;\n',
        'src/plain.mjs': 'export const p = 1;\n',
        'src/data.json': '{ "a": 1 }\n',
        'src/styles.css': '.a { color: red; }\n',
        'src/styles.d.css.ts': 'declare const s: Record<string, string>;\nexport default s;\n',
        'src/config.js': 'export const config = 1;\n',
        'src/config.d.ts': 'export declare const config: 1;\n',
        'src/internal/secret.ts': 'export const s = 1;\n',
        'src/utils/index.ts': 'export const u = 1;\n',
        'src/feature/here.ts': 'export const h = 1;\n',
        'generated/feature/gen.ts': 'export const g = 1;\n',
        'shared/thing.ts': 'export const t = 1;\n',
        'libs/alpha/main.ts': 'export const a = 1;\n',
        'real/linked.ts': 'export const l = 1;\n',
        ...PACKAGES,
      },
      links: { 'src/link': 'real' },
      imports: {
        'src/main.ts': [
          './rel',
          './rel.ts',
          './rel.js',
          './comp',
          './comp.jsx',
          './comp.js',
          './dir',
          './dir/index',
          './dir/index.js',
          './jsdir',
          './pkgdir',
          './typed',
          './legacy',
          './legacy.js',
          './mod.mjs',
          './mod.mts',
          './cmod.cjs',
          './both.js',
          './both',
          './both.mjs',
          './view.js',
          './plain.mjs',
          './data.json',
          './styles.css',
          './link/linked',
          '#internal/secret',
          '#config',
          '@/feature/here',
          '@/feature/gen',
          '~utils',
          'shared/thing',
          'lib-alpha',
          'cond',
          'cond/feature',
          'cond/icons/star',
          'cond/plain/thing.js',
          'cond/package.json',
          'fields',
          'fields/lib/sub',
          'typings',
          'versioned',
          'versioned/sub',
          'untyped',
          '@scope/plain',
          'typesonly',
          'tssource',
          'jsondata/data.json',
        ],
        'src/nested/deep.tsx': ['../rel', '../dir', '@/feature/here', 'cond', '../comp'],
      },
    });
    assert.ok(Object.keys(counts(rules)).length >= 4, JSON.stringify(counts(rules)));
  });

  test('moduleResolution nodenext: ESM and CommonJS importers, conditions, self-reference', () => {
    compare({
      files: {
        'package.json': {
          name: 'app',
          private: true,
          type: 'module',
          imports: { '#lib/*': { types: './types/*.d.ts', import: './src/lib/*.js', require: './src/lib/*.cjs' } },
          exports: { '.': './src/self.js', './util': { types: './src/util.d.ts', default: './src/util.js' } },
        },
        'byakugan.json': { entry: ['src/main.ts'] },
        'tsconfig.json': {
          compilerOptions: { module: 'nodenext', moduleResolution: 'nodenext', noEmit: true, allowJs: true, resolveJsonModule: true, types: [], paths: { '@/*': ['./src/*'] } },
          include: ['src'],
        },
        'src/rel.ts': 'export const r = 1;\n',
        'src/mod.mts': 'export const m = 1;\n',
        'src/cmod.cts': 'export const c = 1;\n',
        'src/dir/index.ts': 'export const d = 1;\n',
        'src/self.ts': 'export const s = 1;\n',
        'src/util.js': 'export const u = 1;\n',
        'src/util.d.ts': 'export declare const u: 1;\n',
        'src/lib/a.ts': 'export const a = 1;\n',
        'src/lib/a.cts': 'export const a = 1;\n',
        'src/data.json': '{ "a": 1 }\n',
        'types/a.d.ts': 'export declare const a: 1;\n',
        ...PACKAGES,
      },
      imports: {
        'src/main.ts': [
          './rel.js',
          './mod.mjs',
          './cmod.cjs',
          './dir/index.js',
          './data.json',
          '@/rel.js',
          '#lib/a',
          'app',
          'app/util',
          'cond',
          'cond/feature',
          'cond/icons/star',
          'fields',
          'typings',
          'untyped',
          'tssource',
        ],
        'src/legacy.cts': ['./rel.js', '#lib/a', 'cond', 'cond/feature', 'fields', 'untyped', 'typesonly'],
        'src/esm.mts': ['./rel.js', 'cond', 'cond/feature'],
      },
    });
  });

  test('workspace packages through node_modules links, with a source condition', () => {
    compare({
      root: 'apps/web',
      files: {
        'package.json': { name: 'root', private: true, workspaces: ['apps/*', 'packages/*'] },
        'package-lock.json': '{}\n',
        'apps/web/package.json': { name: 'web', private: true, type: 'module', dependencies: { '@acme/ui': '*', '@acme/dist': '*', '@acme/raw': '*' } },
        'apps/web/byakugan.json': { entry: ['src/main.ts'], conditions: ['source'] },
        'apps/web/tsconfig.json': { compilerOptions: { module: 'preserve', moduleResolution: 'bundler', noEmit: true, customConditions: ['source'], types: [] }, include: ['src'] },
        'packages/ui/package.json': { name: '@acme/ui', exports: { '.': { source: './src/index.ts', types: './dist/index.d.ts', default: './dist/index.js' }, './button': { source: './src/button.tsx', default: './dist/button.js' } } },
        'packages/ui/src/index.ts': 'export const ui = 1;\n',
        'packages/ui/src/button.tsx': 'export const B = 1;\n',
        'packages/ui/dist/index.js': 'export const ui = 1;\n',
        'packages/ui/dist/index.d.ts': 'export declare const ui: 1;\n',
        'packages/ui/dist/button.js': 'export const B = 1;\n',
        // Types point at sources, runtime at dist: the limit "Workspace packages that export dist/".
        'packages/dist/package.json': { name: '@acme/dist', exports: { '.': { types: './src/index.ts', default: './dist/index.js' } } },
        'packages/dist/src/index.ts': 'export const d = 1;\n',
        'packages/dist/dist/index.js': 'export const d = 1;\n',
        'packages/raw/package.json': { name: '@acme/raw', main: './index.ts' },
        'packages/raw/index.ts': 'export const r = 1;\n',
      },
      links: { 'node_modules/@acme/ui': 'packages/ui', 'node_modules/@acme/dist': 'packages/dist', 'node_modules/@acme/raw': 'packages/raw' },
      imports: { 'apps/web/src/main.ts': ['@acme/ui', '@acme/ui/button', '@acme/dist', '@acme/raw'] },
    });
  });

  test('moduleSuffixes against React Native platform variants', () => {
    compare({
      files: {
        'package.json': { name: 'rn', private: true, dependencies: { 'react-native': '0.76.0' } },
        ...pkg('react-native', { version: '0.76.0', main: './index.js' }, { 'index.js': 'module.exports = {};\n' }),
        'byakugan.json': { entry: ['App.tsx'] },
        'tsconfig.json': { compilerOptions: { module: 'preserve', moduleResolution: 'bundler', noEmit: true, jsx: 'react-jsx', moduleSuffixes: ['.ios', '.native', ''], types: [] }, include: ['App.tsx', 'src'] },
        'src/Button.tsx': 'export const B = 1;\n',
        'src/Button.ios.tsx': 'export const B = 2;\n',
        'src/Card.native.ts': 'export const C = 1;\n',
        'src/Card.ts': 'export const C = 2;\n',
        'src/List.ts': 'export const L = 1;\n',
      },
      imports: { 'App.tsx': ['./src/Button', './src/Card', './src/List'] },
    });
  });

  /**
   * Seeded random layouts of the cases above: files of every extension, `.d.ts` beside `.js`,
   * index directories and `paths`, imported from random depths with random specifier styles.
   * Rerun more with BYAKUGAN_TSC_SEEDS=1-50.
   */
  test('random layouts, one tsc run for all seeds', () => {
    const [from, to] = (process.env.BYAKUGAN_TSC_SEEDS ?? '1-8').split('-').map(Number);
    const files: Record<string, string | object> = {
      'package.json': { name: 'random', private: true, type: 'module' },
      'byakugan.json': { entry: ['main.ts'] },
      'main.ts': 'export {};\n',
      'tsconfig.json': {
        compilerOptions: { module: 'preserve', moduleResolution: 'bundler', noEmit: true, allowJs: true, jsx: 'react-jsx', resolveJsonModule: true, allowImportingTsExtensions: true, types: [], paths: { '~/*': ['./*'] } },
        include: [] as string[],
      },
    };
    const imports: Record<string, string[]> = {};
    for (let seed = from; seed <= to; seed++) {
      const random = mulberry32(seed);
      const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)];
      const root = `s${seed}`;
      (files['tsconfig.json'] as { compilerOptions: object; include: string[] }).include.push(root);
      const dirs = [root, `${root}/a`, `${root}/a/b`, `${root}/c`];
      const importers = [`${root}/i0.ts`, `${root}/a/i1.tsx`, `${root}/a/b/i2.mts`, `${root}/c/i3.cts`];
      for (const i of importers) imports[i] = [];
      for (let n = 0; n < 12; n++) {
        const dir = pick(dirs);
        const name = `f${n}`;
        const stem = `${dir}/${name}`;
        const kind = pick(KINDS);
        for (const [suffix, content] of Object.entries(kind.files)) files[`${stem}${suffix}`] = content;
        const importer = pick(importers);
        const spec = pick(kind.specs);
        let relativePath = relative(dirname(importer), stem);
        if (!relativePath.startsWith('.')) relativePath = `./${relativePath}`;
        const specifier = random() < 0.2 ? `~/${stem}${spec}` : `${relativePath}${spec}`;
        if (!imports[importer].includes(specifier)) imports[importer].push(specifier);
      }
    }
    compare({ files, imports });
  });
});

/** File sets keyed by suffix after the stem, and the specifier suffixes that import them. */
const KINDS: Array<{ files: Record<string, string>; specs: string[] }> = [
  { files: { '.ts': 'export const x = 1;\n' }, specs: ['', '.js', '.ts'] },
  { files: { '.tsx': 'export const x = 1;\n' }, specs: ['', '.js', '.jsx', '.tsx'] },
  { files: { '.mts': 'export const x = 1;\n' }, specs: ['.mjs', '.mts'] },
  { files: { '.cts': 'export const x = 1;\n' }, specs: ['.cjs', '.cts'] },
  { files: { '.js': 'export const x = 1;\n' }, specs: ['', '.js'] },
  { files: { '.jsx': 'export const x = 1;\n' }, specs: ['', '.jsx', '.js'] },
  { files: { '.mjs': 'export const x = 1;\n' }, specs: ['.mjs'] },
  { files: { '.js': 'export const x = 1;\n', '.d.ts': 'export declare const x: 1;\n' }, specs: ['', '.js'] },
  { files: { '.mjs': 'export const x = 1;\n', '.d.mts': 'export declare const x: 1;\n' }, specs: ['.mjs'] },
  { files: { '/index.ts': 'export const x = 1;\n' }, specs: ['', '/index', '/index.js'] },
  { files: { '/index.tsx': 'export const x = 1;\n' }, specs: ['', '/index.js'] },
  { files: { '/index.js': 'export const x = 1;\n', '/index.d.ts': 'export declare const x: 1;\n' }, specs: ['', '/index.js'] },
  { files: { '.json': '{ "x": 1 }\n' }, specs: ['.json'] },
  { files: { '.ts': 'export const x = 1;\n', '.d.ts': 'export declare const x: 1;\n' }, specs: ['', '.js'] },
  { files: { '.ts': 'export const x = 1;\n', '.js': 'export const x = 1;\n' }, specs: ['', '.js'] },
  { files: { '.tsx': 'export const x = 1;\n', '.js': 'export const x = 1;\n' }, specs: ['', '.js'] },
];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
