import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { affected, analyze, createExplain, describeNode, explainChain, explainLabel, readExplain, type Explain } from '../src/index.ts';
import { app, edit, fixture, initRepo, read, write } from './helpers.ts';

const CLI = join(import.meta.dirname, '../src/cli.ts');

const run = (args: string[]) => {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '' } });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
};

/** The monorepo fixture with @acme/ui linked into node_modules the way npm workspaces do it. */
const monorepo = () => {
  const dir = fixture('monorepo');
  mkdirSync(join(dir, 'node_modules/@acme'), { recursive: true });
  symlinkSync('../../packages/ui', join(dir, 'node_modules/@acme/ui'));
  write(dir, '.gitignore', 'node_modules/\n');
  initRepo(dir);
  return { dir, web: join(dir, 'apps/web') };
};

/** What a viewer does: reads the file as text and knows nothing else. */
const reread = (explain: Explain) => readExplain(JSON.stringify(explain));

const labels = (explain: Explain, chain: number[]) => chain.map(i => explainLabel(explain, i));

describe('explain file', () => {
  test('holds one root per entry and per input, entries first', () => {
    const { web } = monorepo();
    const graph = analyze({ cwd: web });
    const explain = reread(createExplain(graph));
    const entries = explain.roots.filter(i => explain.nodes[i].kind === 'entry');
    assert.deepEqual(
      entries.map(i => explain.files[explain.nodes[i].file].key),
      graph.project.entries.map(e => graph.fileKey(e))
    );
    assert.ok(entries.length > 1, 'the fixture has several entries');
    const inputs = explain.roots.slice(entries.length);
    assert.ok(inputs.length > 0);
    assert.ok(inputs.every(i => explain.nodes[i].kind === 'input'));
    for (const i of explain.roots) assert.equal(explain.nodes[i].parent, undefined);
  });

  test('gives every live fragment the chain the graph gives it, as the same text', () => {
    const { web } = monorepo();
    const graph = analyze({ cwd: web });
    const explain = reread(createExplain(graph));
    assert.equal(explain.fingerprint, graph.fingerprint());
    assert.deepEqual(explain.fragments.map(f => f.key), [...graph.live.keys()].sort());
    const roots = new Set(explain.roots);
    for (const fragment of explain.fragments) {
      const live = graph.live.get(fragment.key);
      assert.ok(live);
      assert.equal(fragment.hash, live.hash);
      const chain = explainChain(explain, fragment.via[0]);
      assert.ok(roots.has(chain[0]), `${fragment.key} leads to a root`);
      assert.deepEqual(labels(explain, chain), graph.chain(live.via).map(id => describeNode(graph, id)));
    }
  });

  test('lists every edge, so a node with two importers has both', () => {
    const dir = app({
      'package.json': { name: 'two', type: 'module' },
      'byakugan.json': { entry: ['src/a.ts', 'src/b.ts'] },
      'src/a.ts': "import { shared } from './shared';\nconsole.log(shared);\n",
      'src/b.ts': "import { shared } from './shared';\nconsole.log(shared);\n",
      'src/shared.ts': 'export const unused = 0;\n\nexport const shared = 1;\n',
    });
    const explain = reread(createExplain(analyze({ cwd: dir })));
    const target = explain.nodes.findIndex(n => n.kind === 'export' && n.name === 'shared' && explain.files[n.file].key === 'src/shared.ts');
    assert.notEqual(target, -1);
    const askers = explain.edges.filter(([, to]) => to === target).map(([from]) => explain.files[explain.nodes[from].file].key);
    assert.deepEqual(askers.sort(), ['src/a.ts', 'src/b.ts']);
    // The tree link is one of the edges.
    for (const [index, node] of explain.nodes.entries()) {
      if (node.parent === undefined) continue;
      assert.ok(explain.edges.some(([from, to]) => from === node.parent && to === index), explainLabel(explain, index));
    }
    for (const [from, to] of explain.edges) assert.ok(from < explain.nodes.length && to < explain.nodes.length);
  });

  test('points a declaration at its line, and leaves unused ones out', () => {
    const dir = app({
      'package.json': { name: 'lines', type: 'module' },
      'byakugan.json': { entry: ['src/a.ts'] },
      'src/a.ts': "import { shared } from './shared';\nconsole.log(shared);\n",
      'src/shared.ts': '// a comment\nexport const unused = 0;\n\n/** Docs. */\nexport const shared = 1;\n',
    });
    const explain = reread(createExplain(analyze({ cwd: dir })));
    assert.equal(explain.fragments.find(f => f.key === 'src/shared.ts#shared')?.line, 5);
    assert.equal(explain.fragments.find(f => f.key === 'src/shared.ts#unused'), undefined);
  });

  test('holds no absolute path', () => {
    const { dir, web } = monorepo();
    const text = JSON.stringify(createExplain(analyze({ cwd: web })));
    assert.ok(!text.includes(dir));
  });

  test('with affected, holds each reason and the chain the text output prints', () => {
    const { web, dir } = monorepo();
    edit(dir, 'packages/ui/src/cx.ts', s => s.replace('filter(Boolean)', 'filter(x => Boolean(x))'));
    const graph = analyze({ cwd: web });
    const result = affected({ cwd: web, base: 'main' });
    const explain = reread(createExplain(graph, result));
    assert.equal(explain.affected?.affected, true);
    assert.equal(explain.affected?.reasons.length, result.reasons.length);
    const reason = explain.affected?.reasons.find(r => r.key === 'packages/ui/src/cx.ts#cx');
    assert.ok(reason);
    const original = result.reasons.find(r => r.key === reason.key);
    assert.ok(original);
    assert.deepEqual(labels(explain, reason.chain), original.chain.map(id => describeNode(graph, id)));
    assert.equal(labels(explain, reason.chain)[0], 'apps/web/app/page.tsx (entry)');
    assert.ok(explain.fragments.some(f => f.key === reason.key), 'the changed fragment is in the file');
  });

  test('with affected, a removed export that live code still asks for names every asker', () => {
    const dir = app(
      {
        'package.json': { name: 'gone', type: 'module' },
        'byakugan.json': { entry: ['src/a.ts', 'src/b.ts'] },
        'src/a.ts': "import { shared } from './shared';\nconsole.log(shared);\n",
        'src/b.ts': "import { shared } from './shared';\nconsole.log(shared);\n",
        'src/shared.ts': 'export const shared = 1;\n',
      },
      { repo: true }
    );
    write(dir, 'src/shared.ts', 'export const other = 1;\n');
    const graph = analyze({ cwd: dir });
    const explain = reread(createExplain(graph, affected({ cwd: dir, base: 'main' })));
    const reason = explain.affected?.reasons.find(r => r.key === 'src/shared.ts#shared');
    assert.ok(reason, JSON.stringify(explain.affected?.reasons));
    assert.ok(reason.chain.length > 0);
    const end = reason.chain[reason.chain.length - 1];
    assert.equal(explainLabel(explain, end), 'src/shared.ts › shared');
    assert.ok(reason.wantedBy?.includes(end));
    const askers = explain.edges.filter(([, to]) => to === end).map(([from]) => explain.files[explain.nodes[from].file].key);
    assert.deepEqual(askers.sort(), ['src/a.ts', 'src/b.ts']);
  });

  test('keeps a name the walk never entered only when a reason ends at it', () => {
    const dir = app(
      {
        'package.json': { name: 'local', type: 'module' },
        'byakugan.json': { entry: ['src/a.ts'] },
        'src/a.ts': 'const helper = () => 1;\nexport const main = () => helper() + Math.max(1, 2);\n',
      },
      { repo: true }
    );
    // `Math` is a global: the graph notes that `main` asks for it, and a viewer has no use for that.
    assert.deepEqual(createExplain(analyze({ cwd: dir })).nodes.filter(n => n.missing), []);
    write(dir, 'src/a.ts', 'export const main = () => helper() + Math.max(1, 2);\n');
    const explain = reread(createExplain(analyze({ cwd: dir }), affected({ cwd: dir, base: 'main' })));
    const reason = explain.affected?.reasons.find(r => r.key === 'src/a.ts#helper');
    assert.ok(reason, JSON.stringify(explain.affected?.reasons));
    assert.deepEqual(labels(explain, reason.chain).slice(-2), ['src/a.ts#main', 'src/a.ts#helper']);
    assert.deepEqual(
      explain.nodes.filter(n => n.missing).map(n => n.name),
      ['helper']
    );
    const roots = new Set(explain.roots);
    assert.ok(roots.has(explainChain(explain, reason.chain[reason.chain.length - 1])[0]));
  });
});

describe('--explain', () => {
  test('writes the file only when asked, and leaves the output and the fingerprint alone', () => {
    const { web, dir } = monorepo();
    const file = join(dir, 'out/web.explain.json');
    const plain = run(['hash', '-C', web]);
    assert.ok(!existsSync(file));
    const explained = run(['hash', '-C', web, '--explain', file]);
    assert.equal(explained.code, 0);
    assert.equal(explained.stdout, plain.stdout);
    const explain = readExplain(readFileSync(file, 'utf8'));
    assert.equal(explain.fingerprint, plain.stdout.trim());
    assert.equal(explain.app, 'apps/web');
    assert.equal(explain.affected, undefined);
  });

  test('with affected, adds the verdict', () => {
    const { web, dir } = monorepo();
    edit(dir, 'packages/ui/src/cx.ts', s => s.replace('filter(Boolean)', 'filter(x => Boolean(x))'));
    const file = join(dir, 'web.explain.json');
    const plain = run(['affected', '--base', 'main', '-C', web]);
    const explained = run(['affected', '--base', 'main', '-C', web, '--explain', file]);
    assert.equal(explained.stdout, plain.stdout);
    const explain = readExplain(readFileSync(file, 'utf8'));
    assert.equal(explain.affected?.affected, true);
    assert.deepEqual(explain.affected?.reasons.map(r => r.key), ['packages/ui/src/cx.ts#cx']);
  });

  test('with --workspace, writes one file per app', () => {
    const { dir } = monorepo();
    const out = join(dir, 'explain');
    assert.equal(run(['hash', '--workspace', '-C', dir, '--explain', out]).code, 0);
    assert.equal(readExplain(read(out, 'apps__web.json')).app, 'apps/web');
  });

  test('does not work with why', () => {
    const { web } = monorepo();
    const { code, stderr } = run(['why', 'lodash', '-C', web, '--explain', 'x.json']);
    assert.equal(code, 2);
    assert.match(stderr, /--explain does not work with why/);
  });

  test('refuses a file of another format', () => {
    assert.throws(() => readExplain('{"version":99,"nodes":[],"edges":[],"fragments":[]}'), /format 99/);
    assert.throws(() => readExplain('{"fragments":{}}'), /not a byakugan explain file/);
  });
});
