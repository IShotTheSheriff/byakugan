import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fetchRun, listRuns, parseRunTarget, RUN_META, RUN_VERDICTS, RUNS_DIR, type Gh } from '../src/runs.ts';
import { viewServer } from '../src/view.ts';
import './temp.ts';

const EXPLAIN = JSON.stringify({ version: 1, app: 'apps/web', files: [], nodes: [], roots: [], edges: [], fragments: [], warnings: [] });
const HIT = JSON.stringify({ ...JSON.parse(EXPLAIN), affected: { affected: true, reasons: [{ kind: 'source', key: 'a.ts', detail: 'x', chain: [] }], ignored: [] } });
const MISS = JSON.stringify({ ...JSON.parse(EXPLAIN), app: 'apps/api', affected: { affected: false, reasons: [], ignored: [{ path: 'bun.lock', fragments: [] }] } });

/** A gh that answers from a table, records each call, and writes an artifact on `run download`. */
const fakeGh = (answers: Record<string, unknown>, artifact: Record<string, string> = { 'apps__web.json': EXPLAIN }) => {
  const calls: string[][] = [];
  const gh: Gh = args => {
    calls.push(args);
    if (args[0] === 'run' && args[1] === 'download') {
      const dir = args[args.indexOf('--dir') + 1];
      mkdirSync(dir, { recursive: true });
      for (const [name, text] of Object.entries(artifact)) writeFileSync(join(dir, name), text);
      return '';
    }
    const key = args[0] === 'api' ? args[args.length - 1] : args.slice(0, 3).join(' ');
    if (!(key in answers)) throw new Error(`unexpected gh ${args.join(' ')}`);
    return JSON.stringify(answers[key]);
  };
  return { gh, calls };
};

const SHA = 'a'.repeat(40);
const PR = { number: 12, title: 'Faster search', url: 'https://github.com/acme/shop/pull/12', headRefOid: SHA, headRefName: 'search' };
const RUN = { id: 777, html_url: 'https://github.com/acme/shop/actions/runs/777', head_sha: SHA, head_branch: 'search', pull_requests: [{ number: 12 }] };
const ARTIFACTS = { artifacts: [{ name: 'byakugan-explain', expired: false, created_at: '2026-12-01T10:00:00Z' }] };
const answers = {
  'repo view --json': { nameWithOwner: 'acme/shop' },
  'pr view 12': PR,
  [`repos/acme/shop/actions/runs?head_sha=${SHA}&per_page=50`]: { workflow_runs: [{ id: 778 }, { id: 777 }] },
  'repos/acme/shop/actions/runs/778/artifacts?name=byakugan-explain': { artifacts: [] },
  'repos/acme/shop/actions/runs/777/artifacts?name=byakugan-explain': ARTIFACTS,
  'repos/acme/shop/actions/runs/777': RUN,
};

describe('parseRunTarget', () => {
  test('reads pull request numbers and addresses, and run addresses', () => {
    assert.deepEqual(parseRunTarget('12'), { pr: 12 });
    assert.deepEqual(parseRunTarget('#12'), { pr: 12 });
    assert.deepEqual(parseRunTarget('https://github.com/acme/shop/pull/12'), { repo: 'acme/shop', pr: 12 });
    assert.deepEqual(parseRunTarget('https://github.com/acme/shop/pull/12/files'), { repo: 'acme/shop', pr: 12 });
    assert.deepEqual(parseRunTarget('https://github.com/acme/shop/actions/runs/777/job/9'), { repo: 'acme/shop', runId: 777 });
    assert.deepEqual(parseRunTarget('https://git.acme.dev/acme/shop/pull/3'), { repo: 'git.acme.dev/acme/shop', pr: 3 });
  });

  test('refuses anything else', () => {
    for (const bad of ['web.json', 'http://github.com/acme/shop/pull/12', 'https://github.com/acme/shop/issues/12', 'https://github.com/acme', '12a', 'https://github.com/a;b/shop/pull/1']) {
      assert.equal(parseRunTarget(bad), undefined, bad);
    }
  });
});

describe('fetchRun', () => {
  test('downloads the newest run of the pull request head that has the artifact, with where it came from', () => {
    const root = mkdtempSync(join(tmpdir(), 'byakugan-runs-'));
    const { gh, calls } = fakeGh(answers);
    const id = fetchRun(root, { pr: 12 }, { gh });
    assert.equal(id, 'pr-12-run-777');
    const dir = join(root, RUNS_DIR, id);
    assert.equal(readFileSync(join(dir, 'apps__web.json'), 'utf8'), EXPLAIN);
    const meta = JSON.parse(readFileSync(join(dir, RUN_META), 'utf8'));
    assert.equal(meta.prUrl, PR.url);
    assert.equal(meta.title, 'Faster search');
    assert.equal(meta.runUrl, RUN.html_url);
    assert.equal(meta.sha, SHA);
    assert.equal(readFileSync(join(root, RUNS_DIR, '.gitignore'), 'utf8'), '*\n');
    assert.ok(calls.some(c => c.join(' ') === 'run download 777 --repo acme/shop --name byakugan-explain --dir ' + `${dir}.partial`));
    assert.ok(!existsSync(`${dir}.partial`));

    // A second time it reads what it has.
    const again = fakeGh(answers);
    assert.equal(fetchRun(root, { pr: 12 }, { gh: again.gh }), id);
    assert.ok(!again.calls.some(c => c[0] === 'run'));
  });

  test('finds the pull request of a run address', () => {
    const root = mkdtempSync(join(tmpdir(), 'byakugan-runs-'));
    const { gh } = fakeGh(answers);
    assert.equal(fetchRun(root, { repo: 'acme/shop', runId: 777 }, { gh }), 'pr-12-run-777');
  });

  test('says so when the head commit has no artifact, and leaves nothing behind', () => {
    const root = mkdtempSync(join(tmpdir(), 'byakugan-runs-'));
    const { gh } = fakeGh({ ...answers, 'repos/acme/shop/actions/runs/777/artifacts?name=byakugan-explain': { artifacts: [] } });
    assert.throws(() => fetchRun(root, { pr: 12 }, { gh }), /no "byakugan-explain" artifact on the last commit of pull request 12 \(aaaaaaa\)/);
    assert.deepEqual(listRuns(root), []);
  });
});

describe('saved runs in the viewer', () => {
  const root = mkdtempSync(join(tmpdir(), 'byakugan-runs-'));
  fetchRun(root, { pr: 12 }, { gh: fakeGh(answers, { 'apps__web.json': HIT, 'apps__api.json': MISS }).gh });
  // A run written by hand with --explain, without where it came from.
  mkdirSync(join(root, RUNS_DIR, 'local'), { recursive: true });
  writeFileSync(join(root, RUNS_DIR, 'local', 'web.json'), EXPLAIN);
  writeFileSync(join(root, RUNS_DIR, 'local', 'notes.txt'), 'x');
  mkdirSync(join(root, RUNS_DIR, 'empty'));

  const server = viewServer({ root });
  const ready = new Promise<string>(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
  after(() => server.close());

  test('lists every run with explain files', () => {
    const runs = listRuns(root);
    assert.deepEqual(Object.fromEntries(runs.map(r => [r.id, r.files])), {
      local: ['web.json'],
      'pr-12-run-777': ['apps__api.json', 'apps__web.json'],
    });
    assert.ok(runs[0].time >= runs[1].time);
    assert.equal(runs.find(r => r.id === 'pr-12-run-777')?.meta?.pr, 12);
  });

  test('gives each app its verdict, read once and kept beside the files', async () => {
    const dir = join(root, RUNS_DIR, 'pr-12-run-777');
    // The download already read them.
    assert.ok(existsSync(join(dir, RUN_VERDICTS)));
    const base = await ready;
    const list = (await (await fetch(`${base}/runs.json`)).json()) as { id: string; verdicts?: Record<string, unknown> }[];
    assert.deepEqual(list.find(r => r.id === 'pr-12-run-777')?.verdicts, {
      'apps__api.json': { affected: false, changes: 0, ignored: 1 },
      'apps__web.json': { affected: true, changes: 1, ignored: 0 },
    });
    // A file from `graph --explain` has no verdict.
    assert.deepEqual(list.find(r => r.id === 'local')?.verdicts, {});
    // A file that changes is read again.
    writeFileSync(join(dir, 'apps__api.json'), HIT.replace('"source"', '"source" '));
    assert.equal(listRuns(root, { verdicts: true }).find(r => r.id === 'pr-12-run-777')?.verdicts?.['apps__api.json']?.affected, true);
    writeFileSync(join(dir, 'apps__api.json'), MISS);
  });

  test('serves a run file by run and name, and no other path', async () => {
    const base = await ready;
    const list = (await (await fetch(`${base}/runs.json`)).json()) as { id: string }[];
    assert.equal(list.length, 2);
    const ok = await fetch(`${base}/explain.json?run=pr-12-run-777&file=apps__web.json`);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), HIT);
    for (const bad of ['run=pr-12-run-777&file=byakugan-run.json', 'run=pr-12-run-777&file=byakugan-verdicts.json', 'run=..&file=package.json', 'run=local&file=../pr-12-run-777/apps__web.json', 'run=local&file=notes.txt', '']) {
      assert.equal((await fetch(`${base}/explain.json?${bad}`)).status, 404, bad);
    }
  });
});
