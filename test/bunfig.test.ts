import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { affectedSinceCommit, createManifest } from '../src/affected.ts';
import { bunPreloads } from '../src/bunfig.ts';
import { UsageGraph } from '../src/graph.ts';
import { loadProject } from '../src/project.ts';
import { eachFingerprints, eachProject, eachSinceManifest, entriesReaching } from '../src/select.ts';
import { app, write } from './helpers.ts';

// A Bun monorepo: each package runs `bun test` from its own directory, and its bunfig.toml
// preloads the root test-setup.ts, which imports a helper.
const files = {
  'package.json': { name: 'mono', private: true, type: 'module', workspaces: ['packages/*'] },
  'test-setup.ts': "import { reset } from './test-helpers';\nreset();\n",
  'test-helpers.ts': 'export const reset = () => { (globalThis as any).count = 0; };\n',
  'packages/a/package.json': { name: 'a', type: 'module' },
  'packages/a/bunfig.toml': '[test]\npreload = "../../test-setup.ts"\n',
  'packages/a/src/a.ts': 'export const a = () => 1;\n',
  'packages/a/src/a.test.ts': "import { a } from './a';\nconsole.log(a());\n",
  'packages/b/package.json': { name: 'b', type: 'module' },
  'packages/b/bunfig.toml': '# shared setup\n[test]\npreload = [\n  "../../test-setup.ts", # every test\n]\ntimeout = 5000\n',
  'packages/b/src/b.ts': 'export const b = () => 2;\n',
  'packages/b/src/b.test.ts': "import { b } from './b';\nconsole.log(b());\n",
  'packages/b/src/b2.test.ts': "import { b } from './b';\nconsole.log(b() + 1);\n",
};
const patterns = ['packages/**/*.test.ts'];
const tests = ['packages/a/src/a.test.ts', 'packages/b/src/b.test.ts', 'packages/b/src/b2.test.ts'];

type Files = Record<string, string | object>;

const apply = (dir: string, edits: Record<string, string | null>) => {
  for (const [path, content] of Object.entries(edits)) {
    if (content === null) rmSync(join(dir, path));
    else write(dir, path, content);
  }
};

const build = (dir: string) => {
  const selection = eachProject(loadProject({ cwd: dir }), patterns);
  return { graph: new UsageGraph(selection.project).build(), each: selection.each };
};

/** Git mode: commits `base`, applies `edits` (null deletes), returns the test files reached. */
const viaGit = (edits: Record<string, string | null>, base: Files = files) => {
  const dir = app(base, { repo: true });
  apply(dir, edits);
  const { graph, each } = build(dir);
  const result = affectedSinceCommit(graph, 'main');
  return entriesReaching(graph, [...result.reasons, ...(result.entryReasons ?? [])], each, patterns);
};

/** Manifest mode: saves a manifest with per-file fingerprints, applies `edits`, returns the files whose fingerprint moved. */
const viaManifest = (edits: Record<string, string | null>, base: Files = files) => {
  const dir = app(base, { repo: true });
  const before = build(dir);
  const manifest = createManifest(before.graph, eachFingerprints(before.graph, before.each));
  apply(dir, edits);
  const after = build(dir);
  return eachSinceManifest(after.graph, after.each, manifest);
};

/** A case: its name, the edits (null deletes), the files it reaches ('every' for all three), and the committed files. */
type Case = [name: string, edits: Record<string, string | null>, expected: { all: boolean; files: string[] } | 'every', base?: Files];

/** Each case runs in git mode and against a manifest. */
const runBoth = (cases: Case[]) => {
  for (const [name, edits, expected, base = files] of cases) {
    for (const [mode, run] of [['git mode', viaGit], ['manifest mode', viaManifest]] as const) {
      test(`${name} (${mode})`, () => {
        const result = run(edits, base);
        if (expected === 'every') assert.deepEqual(result.files, tests);
        else assert.deepEqual(result, expected);
      });
    }
  }
};

describe('affected --each with bunfig.toml preload', () => {
  runBoth([
    ['no change reaches no test', {}, { all: false, files: [] }],
    ['a source file reaches only its tests', { 'packages/a/src/a.ts': 'export const a = () => 3;\n' }, { all: false, files: ['packages/a/src/a.test.ts'] }],
    ['the preloaded file reaches every test of both packages', { 'test-setup.ts': "import { reset } from './test-helpers';\nreset();\nreset();\n" }, 'every'],
    ['a helper the preloaded file imports reaches every test', { 'test-helpers.ts': 'export const reset = () => { (globalThis as any).count = 1; };\n' }, 'every'],
    ['one package bunfig.toml reaches every test', { 'packages/a/bunfig.toml': '[test]\npreload = "../../test-setup.ts"\ntimeout = 1000\n' }, 'every'],
    ['a new preload entry reaches every test', { 'packages/b/bunfig.toml': '[test]\npreload = ["../../test-setup.ts", "./extra.ts"]\n', 'packages/b/extra.ts': "console.log('extra');\n" }, 'every'],
    ['deleting the preloaded file reaches every test', { 'test-setup.ts': null }, 'every'],
    ['deleting a bunfig.toml reaches every test', { 'packages/a/bunfig.toml': null }, 'every'],
    ['a new bunfig.toml in a test directory reaches every test', { 'packages/a/src/bunfig.toml': '[test]\npreload = "./x.ts"\n', 'packages/a/src/x.ts': "console.log('x');\n" }, 'every'],
    ['a file the preloaded file does not import reaches no test', { 'other.ts': 'export const other = 2;\n' }, { all: false, files: [] }, { ...files, 'other.ts': 'export const other = 1;\n' }],
  ]);

  test('a top-level preload counts like [test] preload', () => {
    const base = { ...files, 'packages/a/bunfig.toml': 'preload = ["../../test-setup.ts"]\n' };
    assert.deepEqual(viaGit({ 'test-helpers.ts': 'export const reset = () => {};\n' }, base).files, tests);
  });

  test('a bunfig that does not parse reaches every test on any change', () => {
    const base = { ...files, 'packages/a/bunfig.toml': '[test]\npreload = ["../../test-setup.ts"\n' };
    assert.equal(viaGit({ 'packages/b/src/b.ts': 'export const b = () => 4;\n' }, base).all, true);
    assert.equal(viaManifest({ 'packages/b/src/b.ts': 'export const b = () => 4;\n' }, base).all, true);
  });

  test('a preload that does not resolve reaches every test', () => {
    const base = { ...files, 'packages/a/bunfig.toml': '[test]\npreload = "./missing.ts"\n' };
    assert.equal(viaGit({ 'packages/b/src/b.ts': 'export const b = () => 4;\n' }, base).all, true);
  });

  test('a bunfig outside the paths of matched tests does not count', () => {
    const base = { ...files, 'tools/bunfig.toml': '[test]\npreload = "./tools-setup.ts"\n', 'tools/tools-setup.ts': "console.log('t');\n" };
    assert.deepEqual(viaGit({ 'tools/tools-setup.ts': "console.log('u');\n" }, base), { all: false, files: [] });
  });
});

describe('affected --each without bunfig.toml', () => {
  const plain: Files = Object.fromEntries(Object.entries(files).filter(([path]) => !path.endsWith('bunfig.toml')));
  runBoth([
    ['test-setup.ts reaches no test', { 'test-setup.ts': "import { reset } from './test-helpers';\nreset();\nreset();\n" }, { all: false, files: [] }, plain],
    ['a source file reaches only its tests', { 'packages/b/src/b.ts': 'export const b = () => 3;\n' }, { all: false, files: ['packages/b/src/b.test.ts', 'packages/b/src/b2.test.ts'] }, plain],
  ]);
});

describe('bunPreloads', () => {
  test('reads the string and the list form, top-level and under [test]', () => {
    assert.deepEqual(bunPreloads('preload = "./a.ts"\n[test]\npreload = ["./b.ts", \'./c.ts\']\n'), { preload: ['./a.ts', './b.ts', './c.ts'], run: ['./a.ts'] });
  });

  test('reads dotted keys, inline tables, quoted keys and escapes', () => {
    assert.deepEqual(bunPreloads('test.preload = "./a.ts"\n'), { preload: ['./a.ts'], run: [] });
    assert.deepEqual(bunPreloads('test = { preload = ["./b.ts"] }\n'), { preload: ['./b.ts'], run: [] });
    assert.deepEqual(bunPreloads('[test]\n"preload" = "./\\u0063.ts"\n'), { preload: ['./c.ts'], run: [] });
  });

  test('bun run loads preload outside [test] and [serve.static] plugins', () => {
    assert.deepEqual(bunPreloads('[serve.static]\nplugins = ["./tailwind-plugin.ts"]\n[test]\npreload = "./t.ts"\n'), { preload: ['./t.ts'], run: ['./tailwind-plugin.ts'] });
    assert.deepEqual(bunPreloads('[run]\npreload = "./r.ts"\n[install]\nplugins = ["x"]\n'), { preload: ['./r.ts'], run: ['./r.ts'] });
  });

  test('skips other keys, comments, numbers, dates and multi-line strings', () => {
    const text = '# preload = "./no.ts"\nlogLevel = "debug" # preload\n[install]\nexact = true\nwhen = 1979-05-27 07:32:00Z\nnote = """\npreload = "./no.ts"\n"""\n[test]\ncoverage = false\ntimeout = 5_000\npreload = [\n  # "./no.ts",\n  "./yes.ts",\n]\n';
    assert.deepEqual(bunPreloads(text), { preload: ['./yes.ts'], run: [] });
  });

  test('a file it cannot read is an error, never an empty list', () => {
    for (const text of ['[test]\npreload = ["./a.ts"\n', '[test]\npreload = 1\n', '[test]\npreload = [1]\n', '[test\npreload = "./a.ts"\n', 'preload = "./a.ts', '[test]\npreload = "\\q"\n', 'x = ' + '['.repeat(100)]) {
      assert.ok('error' in bunPreloads(text), text);
    }
  });

  test('no preload key is an empty list', () => {
    assert.deepEqual(bunPreloads('[test]\ncoverage = true\n'), { preload: [], run: [] });
    assert.deepEqual(bunPreloads(''), { preload: [], run: [] });
  });
});

// Knip 6.54.0 (#2566): `bun run` loads the top-level preload of bunfig.toml before the app.
describe('bunfig.toml preload for the app', () => {
  const api = (bunfig: string | null, extra: Files = {}) =>
    app(
      {
        'package.json': { name: 'api', private: true, type: 'module', dependencies: { hono: '4.0.0' } },
        '.gitignore': 'node_modules/\n',
        ...(bunfig === null ? {} : { 'bunfig.toml': bunfig }),
        'src/index.ts': "export default { fetch: () => new Response('api') };\n",
        'src/setup.ts': "import { level } from './log-level';\n(globalThis as any).level = level;\n",
        'src/log-level.ts': "export const level = 'info';\n",
        'src/test-setup.ts': "(globalThis as any).testing = true;\n",
        ...extra,
      },
      { repo: true }
    );
  const since = (dir: string) => affectedSinceCommit(new UsageGraph(loadProject({ cwd: dir })).build(), 'main');
  const touch = (dir: string, path: string) => apply(dir, { [path]: `${readFileSync(join(dir, path), 'utf8')}console.log('changed');\n` });

  for (const bunfig of ['preload = ["./src/setup.ts"]\n', 'preload = "src/setup"\n', '[serve.static]\nplugins = ["./src/setup.ts"]\n']) {
    test(`a preload file and what it imports count: ${JSON.stringify(bunfig)}`, () => {
      for (const path of ['src/setup.ts', 'src/log-level.ts']) {
        const dir = api(bunfig);
        touch(dir, path);
        assert.equal(since(dir).affected, true, path);
      }
    });
  }

  test('editing or deleting bunfig.toml is affected, deleting the preload file too', () => {
    const cases: Array<Record<string, string | null>> = [{ 'bunfig.toml': 'preload = []\n' }, { 'bunfig.toml': null }, { 'src/setup.ts': null }];
    for (const edits of cases) {
      const dir = api('preload = ["./src/setup.ts"]\n');
      apply(dir, edits);
      assert.equal(since(dir).affected, true, JSON.stringify(edits));
    }
  });

  test('a file only [test] preload names does not count for the app', () => {
    const dir = api('[test]\npreload = ["./src/test-setup.ts"]\n');
    touch(dir, 'src/test-setup.ts');
    assert.equal(since(dir).affected, false);
  });

  test('without bunfig.toml the preload file does not count', () => {
    const dir = api(null);
    touch(dir, 'src/setup.ts');
    assert.equal(since(dir).affected, false);
  });
});
