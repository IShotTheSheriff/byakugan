import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { affectedSinceCommit, affectedSinceManifest, createManifest } from '../src/affected.ts';
import { UsageGraph } from '../src/graph.ts';
import { loadProject } from '../src/project.ts';
import { eachFingerprints, eachProject, eachSinceManifest, entriesReaching } from '../src/select.ts';
import { app, pkg, write } from './helpers.ts';

const lock = (version: string) =>
  JSON.stringify({ name: 'app', lockfileVersion: 3, packages: { '': { name: 'app' }, 'node_modules/left-pad': { version } } }, null, 2);

const files = {
  'package.json': { name: 'app', private: true, type: 'module', dependencies: { 'left-pad': '1.0.0' } },
  'package-lock.json': lock('1.0.0'),
  '.gitignore': 'node_modules/\n',
  'vitest.config.ts': "export default { test: { environment: 'node' } };\n",
  'src/math.ts': "export const add = (a: number, b: number) => a + b;\nexport const sub = (a: number, b: number) => a - b;\nexport const unused = () => 0;\n",
  'src/pad.ts': "import pad from 'left-pad';\nexport const padded = (s: string) => pad(s, 4);\n",
  'src/ui/index.ts': "export { Button } from './Button';\nexport { Card } from './Card';\n",
  'src/ui/Button.ts': "export const Button = () => 'button';\n",
  'src/ui/Card.ts': "export const Card = () => 'card';\n",
  'src/add.test.ts': "import { add } from './math';\nconsole.log(add(1, 2));\n",
  'src/sub.test.ts': "import { sub } from './math';\nimport { padded } from './pad';\nconsole.log(sub(1, 2), padded('a'));\n",
  'src/button.test.ts': "import { Button } from './ui';\nconsole.log(Button());\n",
  'src/card.test.ts': "import { Card } from './ui';\nconsole.log(Card());\n",
  ...pkg('left-pad', { main: 'index.js' }, { 'index.js': 'module.exports = (s, n) => s.padStart(n);\n' }),
};

/** Commits `files`, applies `edits` (null moves the file out), and returns the test files a change reaches. */
const select = (edits: Record<string, string | null>, base: Record<string, string | object> = files) => {
  const dir = app(base, { repo: true });
  for (const [path, content] of Object.entries(edits)) {
    if (content !== null) write(dir, path, content);
    else {
      mkdirSync(join(dir, '..', 'trash'), { recursive: true });
      renameSync(join(dir, path), join(dir, '..', 'trash', path.replaceAll('/', '_')));
    }
  }
  const patterns = ['src/**/*.test.ts'];
  const selection = eachProject(loadProject({ cwd: dir }), patterns);
  const graph = new UsageGraph(selection.project).build();
  const result = affectedSinceCommit(graph, 'main');
  return entriesReaching(graph, result.reasons, selection.each, patterns);
};

describe('affected --each', () => {
  test('a change to add reaches the test that imports add, not the one that imports sub', () => {
    assert.deepEqual(select({ 'src/math.ts': files['src/math.ts'].replace('a + b', 'a + b + 0') }), { all: false, files: ['src/add.test.ts'] });
  });

  test('a change to an export no test uses reaches none', () => {
    assert.deepEqual(select({ 'src/math.ts': files['src/math.ts'].replace('=> 0', '=> 1') }), { all: false, files: [] });
  });

  test('a barrel splits by export: Card reaches only the Card test', () => {
    assert.deepEqual(select({ 'src/ui/Card.ts': "export const Card = () => 'card!';\n" }), { all: false, files: ['src/card.test.ts'] });
  });

  test('a package bump reaches the tests that use the package', () => {
    assert.deepEqual(select({ 'package-lock.json': lock('1.0.1') }), { all: false, files: ['src/sub.test.ts'] });
  });

  test('a test runner config reaches every test', () => {
    const result = select({ 'vitest.config.ts': "export default { test: { environment: 'jsdom' } };\n" });
    assert.equal(result.all, true);
    assert.equal(result.files.length, 4);
  });

  test('package.json reaches every test', () => {
    const result = select({ 'package.json': JSON.stringify({ ...files['package.json'], type: 'commonjs' }) });
    assert.equal(result.all, true);
  });

  test('a new test file reaches itself, a deleted one nothing', () => {
    assert.deepEqual(select({ 'src/new.test.ts': "import { add } from './math';\nconsole.log(add);\n" }), { all: false, files: ['src/new.test.ts'] });
    assert.deepEqual(select({ 'src/card.test.ts': null }), { all: false, files: [] });
  });

  test('editing a test reaches only that test', () => {
    assert.deepEqual(select({ 'src/add.test.ts': "import { add } from './math';\nconsole.log(add(2, 2));\n" }), { all: false, files: ['src/add.test.ts'] });
  });

  test('a test that imports another test is reached through it', () => {
    const base = {
      ...files,
      'src/shared.test.ts': "import { add } from './math';\nexport const check = () => add(1, 1);\nconsole.log(check());\n",
      'src/uses.test.ts': "import { check } from './shared.test';\nconsole.log(check());\n",
    };
    const edit = { 'src/math.ts': files['src/math.ts'].replace('a + b', 'a + b + 0') };
    assert.deepEqual(select(edit, base), { all: false, files: ['src/add.test.ts', 'src/shared.test.ts', 'src/uses.test.ts'] });
    assert.deepEqual(select({ 'src/math.ts': files['src/math.ts'].replace('a - b', 'a - b - 0') }, base), { all: false, files: ['src/sub.test.ts'] });
  });

  test('a file two tests import with ?raw reaches both', () => {
    const base = {
      ...files,
      'src/snippet.ts': 'export const snippet = 1;\n',
      'src/one.test.ts': "import text from './snippet.ts?raw';\nconsole.log(text);\n",
      'src/two.test.ts': "import text from './snippet.ts?raw';\nconsole.log(text.length);\n",
    };
    assert.deepEqual(select({ 'src/snippet.ts': 'export const snippet = 1; // edited\n' }, base), { all: false, files: ['src/one.test.ts', 'src/two.test.ts'] });
  });

  test('an env value two tests read reaches both, not a third', () => {
    const base = {
      ...files,
      'byakugan.json': { env: ['API_*'] },
      'src/url.ts': 'export const url = process.env.API_URL;\n',
      'src/one.test.ts': "import { url } from './url';\nconsole.log(url);\n",
      'src/two.test.ts': "import { url } from './url';\nconsole.log(url, 2);\n",
    };
    const dir = app(base);
    const patterns = ['src/**/*.test.ts'];
    const build = (value: string) => {
      const saved = process.env.API_URL;
      process.env.API_URL = value;
      try {
        const selection = eachProject(loadProject({ cwd: dir }), patterns);
        return { selection, graph: new UsageGraph(selection.project).build() };
      } finally {
        if (saved === undefined) delete process.env.API_URL;
        else process.env.API_URL = saved;
      }
    };
    const manifest = createManifest(build('a').graph);
    const { selection, graph } = build('b');
    const result = affectedSinceManifest(graph, manifest);
    assert.deepEqual(entriesReaching(graph, result.reasons, selection.each, patterns), { all: false, files: ['src/one.test.ts', 'src/two.test.ts'] });
  });
});

describe('affected --each against a manifest', () => {
  const patterns = ['src/**/*.test.ts'];
  const build = (dir: string, config?: { mode: 'strict' }) => {
    const selection = eachProject(loadProject({ cwd: dir, config }), patterns);
    return { graph: new UsageGraph(selection.project).build(), each: selection.each };
  };
  /** Saves a manifest, applies `edits` (null deletes) and returns the test files whose fingerprint moved. */
  const select = (edits: Record<string, string | null>) => {
    const dir = app(files, { repo: true });
    const before = build(dir);
    const base = createManifest(before.graph, eachFingerprints(before.graph, before.each));
    for (const [path, content] of Object.entries(edits)) {
      if (content === null) rmSync(join(dir, path));
      else write(dir, path, content);
    }
    const after = build(dir);
    return eachSinceManifest(after.graph, after.each, base);
  };
  const tests = ['src/add.test.ts', 'src/button.test.ts', 'src/card.test.ts', 'src/sub.test.ts'];

  test('no change reaches no test', () => {
    assert.deepEqual(select({}), { all: false, files: [] });
  });

  test('a change to add reaches the test that imports add', () => {
    assert.deepEqual(select({ 'src/math.ts': files['src/math.ts'].replace('a + b', 'a + b + 0') }), { all: false, files: ['src/add.test.ts'] });
  });

  test('a change to an export no test uses reaches none', () => {
    assert.deepEqual(select({ 'src/math.ts': files['src/math.ts'].replace('=> 0', '=> 1') }), { all: false, files: [] });
  });

  test('a barrel splits by export', () => {
    assert.deepEqual(select({ 'src/ui/Card.ts': "export const Card = () => 'card!';\n" }), { all: false, files: ['src/card.test.ts'] });
  });

  test('a test that drops an import is the only one reached, though the fragments it used are gone from the graph', () => {
    const edits = { 'src/sub.test.ts': "import { sub } from './math';\nconsole.log(sub(1, 2));\n" };
    assert.deepEqual(select(edits), { all: false, files: ['src/sub.test.ts'] });
  });

  test('an export deleted from under a test reaches that test', () => {
    const edits = { 'src/math.ts': files['src/math.ts'].replace(/export const sub.*\n/, '') };
    assert.deepEqual(select(edits), { all: false, files: ['src/sub.test.ts'] });
  });

  test('an edit inside an installed package reaches the test that uses it', () => {
    const edits = { 'node_modules/left-pad/index.js': 'module.exports = (s, n) => s.padStart(n, "0");\n' };
    assert.deepEqual(select(edits), { all: false, files: ['src/sub.test.ts'] });
  });

  test('the test runner config reaches every test', () => {
    assert.deepEqual(select({ 'vitest.config.ts': "export default { test: { environment: 'jsdom' } };\n" }).files, tests);
  });

  test('a new test is reached, a deleted one is not listed', () => {
    const added = select({ 'src/new.test.ts': "import { add } from './math';\nconsole.log(add(2, 2));\n" });
    assert.deepEqual(added, { all: false, files: ['src/new.test.ts'] });
    assert.deepEqual(select({ 'src/card.test.ts': null }), { all: false, files: [] });
  });

  test('an import that does not resolve reaches every test', () => {
    const result = select({ 'src/add.test.ts': "import { add } from './math';\nimport './gone';\nconsole.log(add(1, 2));\n" });
    assert.equal(result.all, true);
    assert.deepEqual(result.files, tests);
  });

  test('a manifest from another mode reaches every test', () => {
    const dir = app(files, { repo: true });
    const before = build(dir);
    const base = createManifest(before.graph, eachFingerprints(before.graph, before.each));
    const after = build(dir, { mode: 'strict' });
    assert.equal(eachSinceManifest(after.graph, after.each, base).all, true);
  });

  test('a manifest without per-file fingerprints reaches every test', () => {
    const dir = app(files, { repo: true });
    const { graph, each } = build(dir);
    assert.equal(eachSinceManifest(graph, each, createManifest(graph)).all, true);
  });

  test('a file fingerprint depends only on what that file reaches', () => {
    const dir = app(files, { repo: true });
    const before = build(dir);
    const first = eachFingerprints(before.graph, before.each);
    write(dir, 'src/ui/Button.ts', "export const Button = () => 'button!';\n");
    const after = build(dir);
    const second = eachFingerprints(after.graph, after.each);
    assert.deepEqual(Object.keys(first), tests);
    assert.notEqual(second['src/button.test.ts'], first['src/button.test.ts']);
    for (const other of tests.filter(t => t !== 'src/button.test.ts')) assert.equal(second[other], first[other], other);
  });
});

describe('a manifest that cannot be compared', () => {
  const graphOf = (config?: { mode: 'strict' }) => new UsageGraph(loadProject({ cwd: app(files, { repo: true }), config })).build();

  test('another byakugan version is affected, with one reason that says why', () => {
    const graph = graphOf();
    const result = affectedSinceManifest(graph, { ...createManifest(graph), byakugan: '0.0.1' });
    assert.equal(result.affected, true);
    assert.equal(result.reasons.length, 1);
    assert.match(result.reasons[0].detail, /written by byakugan 0\.0\.1 and this is \d/);
  });

  test('a manifest in the old format is affected', () => {
    const graph = graphOf();
    const { fingerprint, fragments } = createManifest(graph);
    const result = affectedSinceManifest(graph, { version: 1, fingerprint, fragments });
    assert.match(result.reasons[0].detail, /has format 1 and this byakugan writes format 2/);
  });

  test('another mode is affected', () => {
    const base = createManifest(graphOf());
    const result = affectedSinceManifest(graphOf({ mode: 'strict' }), base);
    assert.match(result.reasons[0].detail, /written in behavior mode and this run is in strict mode/);
  });

  test('the same version and mode compare as before', () => {
    const graph = graphOf();
    assert.equal(affectedSinceManifest(graph, createManifest(graph)).affected, false);
  });
});

describe('affected --each with Storybook', () => {
  const stories = {
    ...files,
    '.storybook/main.ts': "export default { stories: ['../src/**/*.stories.ts'] };\n",
    '.storybook/preview.ts': "import { theme } from '../src/theme';\nexport const parameters = { theme };\n",
    'src/theme.ts': "export const theme = 'light';\n",
    'src/button.stories.ts': "import { Button } from './ui';\nexport default { component: Button };\n",
    'src/card.stories.ts': "import { Card } from './ui';\nexport default { component: Card };\n",
  };
  const reached = (edits: Record<string, string>) => {
    const dir = app(stories, { repo: true });
    for (const [path, content] of Object.entries(edits)) write(dir, path, content);
    const patterns = ['src/**/*.stories.ts'];
    const selection = eachProject(loadProject({ cwd: dir }), patterns);
    const graph = new UsageGraph(selection.project).build();
    return entriesReaching(graph, affectedSinceCommit(graph, 'main').reasons, selection.each, patterns);
  };

  test('a component reaches only its story', () => {
    assert.deepEqual(reached({ 'src/ui/Card.ts': "export const Card = () => 'card!';\n" }), { all: false, files: ['src/card.stories.ts'] });
  });

  test('what .storybook/preview imports reaches every story', () => {
    const result = reached({ 'src/theme.ts': "export const theme = 'dark';\n" });
    assert.equal(result.all, true);
    assert.equal(result.files.length, 2);
  });

  test('.storybook/main reaches every story', () => {
    assert.equal(reached({ '.storybook/main.ts': "export default { stories: ['../src/**/*.stories.ts'], addons: [] };\n" }).all, true);
  });
});

describe('affected --each with one import() pattern in several tests', () => {
  const load = "export const load = (l: string) => import(`../locales/${l}.json`);\n";
  const shared = {
    'package.json': { name: 'app', private: true, type: 'module' },
    'vitest.config.ts': "export default { test: { environment: 'node' } };\n",
    'src/locales/en.json': '{ "hi": "hi" }\n',
    'src/other/data.json': '{ "x": 1 }\n',
    'src/a/x.test.ts': load,
    'src/b/y.test.ts': load,
    'src/c/z.test.ts': load,
    'src/d/plain.test.ts': "console.log('plain');\n",
  };
  const build = (dir: string) => {
    const selection = eachProject(loadProject({ cwd: dir }), ['src/**/*.test.ts']);
    return { graph: new UsageGraph(selection.project).build(), each: selection.each };
  };
  const reached = (edits: Record<string, string>) => {
    const dir = app(shared, { repo: true });
    for (const [path, content] of Object.entries(edits)) write(dir, path, content);
    const { graph, each } = build(dir);
    return entriesReaching(graph, affectedSinceCommit(graph, 'main').reasons, each, ['src/**/*.test.ts']);
  };

  test('a file the pattern matches reaches every test that uses the pattern', () => {
    assert.deepEqual(reached({ 'src/locales/en.json': '{ "hi": "hello" }\n' }), { all: false, files: ['src/a/x.test.ts', 'src/b/y.test.ts', 'src/c/z.test.ts'] });
  });

  test('a new file the pattern matches reaches every test that uses the pattern', () => {
    assert.deepEqual(reached({ 'src/locales/pl.json': '{ "hi": "cześć" }\n' }).files, ['src/a/x.test.ts', 'src/b/y.test.ts', 'src/c/z.test.ts']);
  });

  test('a file the pattern does not match reaches none', () => {
    assert.deepEqual(reached({ 'src/other/data.json': '{ "x": 2 }\n' }), { all: false, files: [] });
  });

  test('a file the pattern matches moves the fingerprint of every test that uses the pattern, not the others', () => {
    const dir = app(shared, { repo: true });
    const before = build(dir);
    const first = eachFingerprints(before.graph, before.each);
    write(dir, 'src/locales/en.json', '{ "hi": "hello" }\n');
    const after = build(dir);
    const second = eachFingerprints(after.graph, after.each);
    const moved = Object.keys(first).filter(f => first[f] !== second[f]).sort();
    assert.deepEqual(moved, ['src/a/x.test.ts', 'src/b/y.test.ts', 'src/c/z.test.ts']);
  });

  const fresh = {
    ...files,
    'src/cast.test.ts': "const m = await import('./math?real' as string);\nconsole.log(m);\n",
    'src/time.test.ts': 'const m = await import(`./math?t=${Date.now()}`);\nconsole.log(m);\n',
  };

  test('a file imported with a query behind a cast or in a template reaches those tests', () => {
    const edit = { 'src/math.ts': files['src/math.ts'].replace('a + b', 'a + b + 0') };
    assert.deepEqual(select(edit, fresh), { all: false, files: ['src/add.test.ts', 'src/cast.test.ts', 'src/time.test.ts'] });
  });

  test('a file such a test does not import does not reach it', () => {
    assert.deepEqual(select({ 'src/ui/Card.ts': "export const Card = () => 'card!';\n" }, fresh), { all: false, files: ['src/card.test.ts'] });
  });

  test('a relative pattern that matches no file warns', () => {
    const warnings = (content: string) => {
      const dir = app({ ...shared, 'src/a/x.test.ts': content }, { repo: true });
      return build(dir).graph.warnings;
    };
    assert.deepEqual(warnings(load), []);
    assert.deepEqual(warnings(load.replace('.json', '.yaml')), ['src/a/x.test.ts: cannot follow import(`../locales/${…}.yaml`), which matches no file; list its targets in "entry" or "inputs"']);
  });
});

describe('affected --each when a change reaches tests by different routes', () => {
  const shared = {
    'package.json': { name: 'app', private: true, type: 'module' },
    'vitest.config.ts': "export default { test: { environment: 'node' } };\n",
    'src/rate.ts': 'export const rate = 2;\nexport const oldRate = 3;\n',
    'src/price.ts': "import { rate } from './rate';\nexport const price = () => rate;\n",
    'src/utils.ts': "export * from './rate';\nexport { Badge as default } from './label';\n",
    'src/label.ts': "console.log('label runs');\nexport const Badge = 1;\n",
    'src/price.test.ts': "import { price } from './price';\nconsole.log(price());\n",
    'src/rate.test.ts': "import { rate } from './utils';\nconsole.log(rate);\n",
    'src/old.test.ts': "import * as u from './utils';\nconsole.log(u.oldRate);\n",
    'src/whole.test.ts': "import * as u from './utils';\nconsole.log(u);\n",
    'src/label.test.ts': "import { Badge } from './label';\nconsole.log(Badge);\n",
    'src/entry.test.ts': "import { oldRate } from './rate';\nexport const load = () => oldRate;\nconsole.log(oldRate);\n",
    'src/uses-entry.test.ts': "import { load } from './entry.test';\nconsole.log(load);\n",
  };
  const reached = (edits: Record<string, string>) => {
    const dir = app(shared, { repo: true });
    for (const [path, content] of Object.entries(edits)) write(dir, path, content);
    const patterns = ['src/**/*.test.ts'];
    const selection = eachProject(loadProject({ cwd: dir }), patterns);
    const graph = new UsageGraph(selection.project).build();
    const result = affectedSinceCommit(graph, 'main');
    return entriesReaching(graph, [...result.reasons, ...(result.entryReasons ?? [])], selection.each, patterns);
  };

  test('an export that loses its keyword reaches every test that asked for it, by any route, not a test that takes another name', () => {
    const result = reached({ 'src/rate.ts': 'const rate = 2;\nexport const oldRate = 3;\n' });
    assert.deepEqual(result, { all: false, files: ['src/price.test.ts', 'src/rate.test.ts', 'src/whole.test.ts'] });
  });

  test('an export removed from a test file reaches that file and the test that imports it', () => {
    const result = reached({ 'src/entry.test.ts': "import { oldRate } from './rate';\nconst load = () => oldRate;\nconsole.log(oldRate);\n" });
    assert.deepEqual(result, { all: false, files: ['src/entry.test.ts', 'src/uses-entry.test.ts'] });
  });

  test('a dropped re-export of a module that runs code reaches the tests that loaded it only through it, not one that imports it directly', () => {
    const result = reached({ 'src/utils.ts': "export * from './rate';\n" });
    assert.deepEqual(result, { all: false, files: ['src/old.test.ts', 'src/rate.test.ts', 'src/whole.test.ts'] });
  });
});

describe('affected --each against a manifest, through an import cycle', () => {
  // src/ring/r0.ts ... r39.ts import each other in a ring. r10 also imports leaf.ts, and up.ts
  // imports the ring from outside.
  const ring: Record<string, string> = {
    'src/leaf.ts': 'export const leaf = () => 100;\n',
    'src/up.ts': "import { v0 } from './ring/r0';\nexport const up = () => v0(3);\n",
    'src/ring.test.ts': "import { v0 } from './ring/r0';\nconsole.log(v0(5));\n",
    'src/leaf.test.ts': "import { leaf } from './leaf';\nconsole.log(leaf());\n",
    'src/up.test.ts': "import { up } from './up';\nconsole.log(up());\n",
  };
  for (let i = 0; i < 40; i++) {
    const next = (i + 1) % 40;
    const leaf = i === 10 ? "import { leaf } from '../leaf';\n" : '';
    const value = i === 10 ? 'leaf()' : String(i);
    ring[`src/ring/r${i}.ts`] = `${leaf}import { v${next} } from './r${next}';\nexport const v${i} = (n: number): number => (n > 0 ? v${next}(n - 1) : ${value});\n`;
  }
  const build = (dir: string) => {
    const selection = eachProject(loadProject({ cwd: dir }), ['src/**/*.test.ts']);
    return { graph: new UsageGraph(selection.project).build(), each: selection.each };
  };
  const select = (path: string, content: string) => {
    const dir = app({ ...files, ...ring }, { repo: true });
    const before = build(dir);
    const base = createManifest(before.graph, eachFingerprints(before.graph, before.each));
    write(dir, path, content);
    const after = build(dir);
    return eachSinceManifest(after.graph, after.each, base);
  };

  test('a change inside the cycle reaches every test that enters it, and no test outside it', () => {
    const result = select('src/ring/r30.ts', ring['src/ring/r30.ts'].replace(': 30)', ': 31)'));
    assert.deepEqual(result, { all: false, files: ['src/ring.test.ts', 'src/up.test.ts'] });
  });

  test('a change below the cycle reaches the tests through it', () => {
    const result = select('src/leaf.ts', 'export const leaf = () => 101;\n');
    assert.deepEqual(result, { all: false, files: ['src/leaf.test.ts', 'src/ring.test.ts', 'src/up.test.ts'] });
  });
});
