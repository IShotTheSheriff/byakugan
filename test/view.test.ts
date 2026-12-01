import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import vm from 'node:vm';
import { affected, analyze, createExplain, type Explain } from '../src/index.ts';
import { viewServer } from '../src/view.ts';
import { edit, fixture, initRepo, write } from './helpers.ts';

const CLI = join(import.meta.dirname, '../src/cli.ts');
const PAGE = readFileSync(join(import.meta.dirname, '../viewer/index.html'), 'utf8');

const run = (args: string[], cwd?: string) => {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
};

/** The monorepo fixture with one change that reaches the app, and its explain file. */
const changed = () => {
  const dir = fixture('monorepo');
  mkdirSync(join(dir, 'node_modules/@acme'), { recursive: true });
  symlinkSync('../../packages/ui', join(dir, 'node_modules/@acme/ui'));
  write(dir, '.gitignore', 'node_modules/\n');
  initRepo(dir);
  edit(dir, 'packages/ui/src/cx.ts', s => s.replace('filter(Boolean)', 'filter(x => Boolean(x))'));
  const web = join(dir, 'apps/web');
  const explain = createExplain(analyze({ cwd: web }), affected({ cwd: web, base: 'main' }));
  const file = join(dir, 'web.explain.json');
  writeFileSync(file, JSON.stringify(explain));
  return { dir, file, explain };
};

describe('byakugan view', () => {
  const { file, explain } = changed();
  const server = viewServer(file);
  const ready = new Promise<string>(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
  after(() => server.close());

  test('serves the viewer and the file, and nothing else', async () => {
    const base = await ready;
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    assert.equal(await page.text(), PAGE);
    const data = await fetch(`${base}/explain.json`);
    assert.deepEqual(await data.json(), JSON.parse(JSON.stringify(explain)));
    assert.equal((await fetch(`${base}/../package.json`)).status, 404);
    assert.equal((await fetch(`${base}/explain.json`, { method: 'POST' })).status, 405);
  });

  test('reads the file again on each request', async () => {
    const base = await ready;
    writeFileSync(file, JSON.stringify({ ...explain, app: 'renamed' }));
    assert.equal(((await (await fetch(`${base}/explain.json`)).json()) as Explain).app, 'renamed');
    writeFileSync(file, JSON.stringify(explain));
  });

  test('refuses a file that is not an explain file, and a missing one', () => {
    const { dir } = changed();
    write(dir, 'other.json', '{"fragments":{}}');
    const bad = run(['view', join(dir, 'other.json'), '--port', '0']);
    assert.equal(bad.code, 2);
    assert.match(bad.stderr, /not a byakugan explain file/);
    assert.match(run(['view', join(dir, 'none.json'), '--port', '0']).stderr, /no such file/);
    const none = run(['view'], dir);
    assert.equal(none.code, 2);
    assert.match(none.stderr, /no saved runs in .*tmp\/byakugan/);
    const neither = run(['view', 'not-a-file.json'], dir);
    assert.equal(neither.code, 2);
    assert.match(neither.stderr, /not a pull request or a workflow run/);
    assert.match(run(['view', file, '--port', 'x']).stderr, /--port must be a number/);
  });
});

describe('viewer page', () => {
  /** The page's script with no browser: its functions become globals, and loading waits forever. */
  const script = /<script>([\s\S]*)<\/script>/.exec(PAGE)?.[1] ?? '';
  const context = vm.createContext({ document: { getElementById: () => ({}) }, fetch: () => new Promise(() => {}), location: { search: '' }, URLSearchParams });
  vm.runInContext(script, context);
  type View = {
    key: string;
    kind: string;
    title: string;
    kids: View[];
    up: View | null;
    changes: number;
    hue: number | null;
    idx?: number;
    target?: number;
    pass?: boolean;
    end?: View;
    hops?: number;
    ends?: unknown[];
    quiet?: boolean;
  };
  const build = (e: Explain) => (context as unknown as { build: (e: Explain) => { root: View; byIdx: Map<number, View>; byKey: Map<string, View> } }).build(e);
  const { explain } = changed();
  const model = build(JSON.parse(JSON.stringify(explain)) as Explain);

  test('loads nothing from another origin and writes no HTML from the file', () => {
    assert.doesNotMatch(PAGE, /https?:\/\/(?!www\.w3\.org\/2000\/svg)/);
    assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(/);
  });

  test('puts the changes first, then one branch per entry, then the inputs', () => {
    const kids = model.root.kids;
    assert.equal(kids[0].key, 'g/changes');
    assert.equal(kids[kids.length - 1].key, 'g/inputs');
    const entries = kids.slice(1, -1);
    assert.equal(entries.length, explain.roots.filter(i => explain.nodes[i].kind === 'entry').length);
    assert.ok(entries.length > 1);
    // The entry the change reaches comes before the ones it does not.
    assert.equal(entries[0].title, 'app/page.tsx');
    assert.equal(entries[0].changes, 1);
    assert.ok(entries.slice(1).every(e => e.changes === 0));
  });

  test('finds a place in the tree for every node of the file', () => {
    for (let i = 0; i < explain.nodes.length; i++) {
      const view = model.byIdx.get(i);
      assert.ok(view, `node ${i}`);
      let top = view;
      while (top.up) top = top.up;
      assert.equal(top, model.root);
    }
  });

  test('leads from a change down the marked branches to the changed declaration', () => {
    const change = model.root.kids[0].kids[0];
    assert.equal(change.title, 'packages/ui/src/cx.ts#cx');
    const target = model.byIdx.get(change.target ?? -1);
    assert.ok(target);
    assert.equal(target.title, 'cx');
    for (let v: View | null = target; v; v = v.up) assert.ok(v.changes > 0, v.title);
  });

  test('colours only the nodes on the way to a change', () => {
    let coloured = 0;
    for (const v of model.byKey.values()) {
      if (v.kind !== 'node') continue;
      assert.equal(v.hue, v.changes > 0 ? 85 : null, v.title);
      if (v.hue !== null) coloured++;
    }
    assert.ok(coloured > 0);
  });

  test('walks a chain of nodes with one branch each in one go, and stops at a change or above a leaf', () => {
    let chains = 0;
    for (const v of model.byKey.values()) {
      if (!v.pass) {
        assert.equal(v.end, v);
        continue;
      }
      chains++;
      let steps = 0;
      let at = v;
      while (at.pass) {
        assert.equal(at.kids.length, 1);
        assert.equal(at.ends?.length ?? 0, 0);
        at = at.kids[0];
        steps++;
      }
      assert.equal(v.end, at);
      assert.equal(v.hops, steps);
      assert.ok(at.kids.length !== 1 || !at.kids[0].kids.length || (at.ends?.length ?? 0) > 0, at.title);
    }
    assert.ok(chains > 0);
  });

  test('lists the changed files the app does not use after the ones that reach it, grey', () => {
    const affected = explain.affected;
    assert.ok(affected);
    const withIgnored = build(JSON.parse(JSON.stringify({ ...explain, affected: { ...affected, ignored: [{ path: 'README.md', fragments: [] }, { path: 'packages/ui/src/old.ts', fragments: ['packages/ui/src/old.ts#old'] }] } })) as Explain);
    const box = withIgnored.root.kids[0];
    assert.equal(box.key, 'g/changes');
    assert.equal(box.changes, affected.reasons.length);
    // Arrays from the page's context have another Array, so they are copied before comparing.
    assert.deepEqual(Array.from(box.kids, k => k.kind), [...affected.reasons.map(() => 'change'), 'ignored', 'ignored']);
    assert.deepEqual(Array.from(box.kids.slice(-2), k => [k.title, k.quiet]), [['README.md', true], ['packages/ui/src/old.ts', true]]);
    // An app no change reaches still shows the ones that did not.
    const none = build(JSON.parse(JSON.stringify({ ...explain, affected: { affected: false, reasons: [], ignored: [{ path: 'bun.lock', fragments: [] }] } })) as Explain);
    assert.equal(none.root.kids[0].key, 'g/changes');
    assert.equal(none.root.kids[0].changes, 0);
    assert.equal(none.root.kids[0].hue, null);
  });
});
