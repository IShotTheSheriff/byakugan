import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { affectedSinceCommit, createManifest, type AffectedReason } from '../src/affected.ts';
import { UsageGraph } from '../src/graph.ts';
import { loadProject } from '../src/project.ts';
import { eachFingerprints, eachProject, eachSinceManifest, entriesReaching } from '../src/select.ts';
import { app, git } from './helpers.ts';
import { FILES, mutate, rng } from './seeded.ts';

/**
 * `--each` answers for many test files from one graph. The oracle answers for one file at a time:
 * a project whose only entries are that file and the config and runner files `eachProject` keeps.
 * If the oracle says a file is affected, `--each` must list it or say "all". Git mode compares with
 * the oracle's git mode, a manifest with the oracle's fingerprint. Files `--each` lists that the
 * oracle calls unaffected are over-approximation; the test counts them without failing.
 * A failure prints its seed; rerun one with BYAKUGAN_SEEDS=330-330.
 */
const { 'byakugan.json': _config, 'src/main.ts': _main, ...APP } = FILES;
const lines = (...l: string[]) => l.join('\n') + '\n';

const PROJECT: Record<string, string | object> = {
  ...APP,
  'vitest.config.ts': "export default { test: { setupFiles: ['./test.setup.ts'] } };\n",
  'test.setup.ts': "import './src/setup';\n",
  'src/test-utils.ts': lines("export { log } from './log';", "export * from './rate';", "export { Badge as default } from './label';"),
  'src/locales/en.json': '{ "hi": "hi" }\n',
  'src/locales/pl.json': '{ "hi": "czesc" }\n',
  'src/price.test.ts': lines("import { price } from './barrel';", 'console.log(price(1));'),
  'src/math.test.ts': lines("import * as math from './math';", 'console.log(math.add(1, 2), math.mul(2, 3));'),
  'src/run.test.ts': lines("import run, { helper } from './run';", "import type { Options } from './types';", 'const o: Options = { depth: 2 };', 'console.log(run(o), helper());'),
  'src/view.test.tsx': lines("import { View } from './view';", "import { aliased } from '@/aliased';", 'console.log(View, aliased);'),
  'src/lazy.test.ts': lines("import { deep } from './dir';", "import data from './data.json' with { type: 'json' };", "export const load = () => import('./lazy');", 'console.log(deep, data.b);'),
  'src/shape.test.ts': lines("import './shape';", "import { extra } from './barrel';", 'console.log(extra.e1);'),
  'src/utils-a.test.ts': lines("import { log, rate } from './test-utils';", 'console.log(log(rate));'),
  'src/utils-b.test.ts': lines("import * as utils from './test-utils';", 'console.log(utils.oldRate);'),
  'src/pure.test.ts': lines("import { one } from 'pure';", "import Badge from './test-utils';", 'console.log(one, Badge);'),
  'src/locale.test.ts': lines('const load = (l: string) => import(`./locales/${l}.json`);', "console.log(load('en'));"),
  'src/combo.test.ts': lines("import { load } from './lazy.test';", "import type { Depth } from './depth';", 'const d: Depth = 1;', 'console.log(load, d);'),
};
const PATTERNS = ['src/**/*.test.{ts,tsx}'];

/** The graph of one matched file alone, with the shared entries `eachProject` keeps. */
const single = (dir: string, file: string) => {
  const loaded = loadProject({ cwd: dir });
  const graph = new UsageGraph(eachProject(loaded, [file]).project).build();
  return graph;
};
const relative = (dir: string, file: string) => file.slice(dir.length + 1);
const describeReasons = (reasons: AffectedReason[]) => reasons.map(r => `${r.kind} ${r.key}: ${r.detail}`).join('; ') || '(none)';

describe('--each against one analysis per file', () => {
  const [from, to] = (process.env.BYAKUGAN_SEEDS ?? '1-8').split('-').map(Number);

  test(`seeds ${from} to ${to}: every file the single-file analysis calls affected is listed`, t => {
    const dir = app(PROJECT, { repo: true });
    const baseSelection = eachProject(loadProject({ cwd: dir }), PATTERNS);
    assert.equal(baseSelection.each.length, 11);
    const baseGraph = new UsageGraph(baseSelection.project).build();
    const manifest = createManifest(baseGraph, eachFingerprints(baseGraph, baseSelection.each));
    const baseFingerprints = new Map(baseSelection.each.map(f => [baseGraph.fileKey(f), single(dir, relative(dir, f)).fingerprint()]));

    const holes: string[] = [];
    const counts = { checks: 0, affected: 0, gitExtra: 0, gitAll: 0, manifestExtra: 0, manifestAll: 0 };
    for (let seed = from; seed <= to; seed++) {
      git(dir, 'checkout', '-q', '.');
      git(dir, 'clean', '-qfd');
      const random = rng(seed);
      const edits: string[] = [];
      for (let i = 0, n = 1 + Math.floor(random() * 3); i < n; i++) {
        const edit = mutate(dir, random, PROJECT);
        if (edit) edits.push(edit);
      }
      if (edits.length === 0) continue;
      const selection = eachProject(loadProject({ cwd: dir }), PATTERNS);
      const graph = new UsageGraph(selection.project).build();
      const result = affectedSinceCommit(graph, 'main');
      const byGit = entriesReaching(graph, [...result.reasons, ...(result.entryReasons ?? [])], selection.each, PATTERNS);
      const byManifest = eachSinceManifest(graph, selection.each, manifest);      for (const file of selection.each) {
        const key = graph.fileKey(file);
        const alone = single(dir, relative(dir, file));
        const gitSays = affectedSinceCommit(alone, 'main');
        const moved = alone.fingerprint() !== baseFingerprints.get(key);
        const listedByGit = byGit.all || byGit.files.includes(key);
        const listedByManifest = byManifest.all || byManifest.files.includes(key);
        const where = `seed ${seed}: ${edits.join(' | ')}: ${key}`;
        counts.checks++;
        if (gitSays.affected || moved) counts.affected++;
        if (gitSays.affected && !listedByGit) holes.push(`${where}: --each in git mode misses it; alone: ${describeReasons(gitSays.reasons)}`);
        if (moved && !listedByManifest) holes.push(`${where}: --each against a manifest misses it; alone, its fingerprint moved`);
        if (moved && !gitSays.affected) holes.push(`${where}: alone, its fingerprint moved and git mode says unaffected`);
        if (!gitSays.affected && listedByGit) byGit.all ? counts.gitAll++ : counts.gitExtra++;
        if (!moved && listedByManifest) byManifest.all ? counts.manifestAll++ : counts.manifestExtra++;
      }
    }
    t.diagnostic(
      `${counts.checks} file verdicts, ${counts.affected} affected alone; listed though unaffected alone: git mode ${counts.gitExtra} by name and ${counts.gitAll} through "all", manifest ${counts.manifestExtra} by name and ${counts.manifestAll} through "all"`
    );
    assert.deepEqual(holes, []);
    // The edits must bite, or the test proves nothing.
    assert.ok(counts.affected > counts.checks / 10 || to - from < 20, `only ${counts.affected} of ${counts.checks} verdicts were affected`);
  });
});
