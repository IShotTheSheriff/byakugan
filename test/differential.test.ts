import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createContext, Script } from 'node:vm';
import { buildSync } from 'esbuild';
import { affected, analyze } from '../src/index.ts';
import { app, git } from './helpers.ts';
import { FILES, mutate, rng } from './seeded.ts';

/**
 * Git mode works out the base side from a diff, with one special case per kind of change. The
 * fingerprint needs none: it hashes the graph. So for any edit, a fingerprint that moved must come
 * with "affected". This test applies seeded random edits to a small project that uses most import
 * forms and checks that. It also runs the project (`trace`): an app that behaves differently must
 * move the fingerprint and be affected, which checks the fingerprint itself against the runtime.
 * A failure prints its seed; rerun one with BYAKUGAN_SEEDS=330-330.
 */

/**
 * What the app does when it runs: esbuild bundles src/main.ts and node:vm runs it, recording what
 * it logs, the globals it sets and the kind of error it throws. Functions show as `[function]`,
 * since esbuild may rename their locals when an unrelated file changes. Stylesheets load empty.
 * Undefined when the project no longer builds.
 */
const trace = (dir: string): string | undefined => {
  let code: string;
  try {
    const out = buildSync({ absWorkingDir: dir, entryPoints: ['src/main.ts'], bundle: true, write: false, format: 'cjs', platform: 'node', loader: { '.css': 'empty' }, logLevel: 'silent' });
    code = out.outputFiles[0].text;
  } catch {
    return;
  }
  const seen = new WeakSet<object>();
  const value = (_key: string, v: unknown) => {
    if (typeof v === 'function') return '[function]';
    if (typeof v === 'bigint' || typeof v === 'symbol' || v === undefined) return String(v);
    if (v && typeof v === 'object') {
      if (seen.has(v)) return '[seen]';
      seen.add(v);
    }
    return v;
  };
  const lines: string[] = [];
  const context = createContext({ console: { log: (...args: unknown[]) => lines.push(JSON.stringify(args, value)) }, module: { exports: {} }, exports: {}, require: () => ({}) });
  const own = new Set(Object.keys(context));
  try {
    new Script(code).runInContext(context, { timeout: 1000 });
  } catch (error) {
    lines.push(`throws ${(error as Error)?.constructor?.name ?? typeof error}`);
  }
  for (const key of Object.keys(context).sort()) if (!own.has(key)) lines.push(`global ${key} = ${JSON.stringify(context[key], value)}`);
  return lines.join('\n');
};

describe('git mode against the fingerprint', () => {
  const [from, to] = (process.env.BYAKUGAN_SEEDS ?? '1-150').split('-').map(Number);

  test(`seeds ${from} to ${to}: a fingerprint that moved, or an app that runs differently, is reported as affected`, t => {
    const dir = app(FILES, { repo: true });
    const base = analyze({ cwd: dir }).fingerprint();
    const baseTrace = trace(dir);
    assert.ok(baseTrace, 'the project builds');
    const holes: string[] = [];
    let moved = 0;
    let ran = 0;
    for (let seed = from; seed <= to; seed++) {
      git(dir, 'checkout', '-q', '.');
      git(dir, 'clean', '-qfd');
      const random = rng(seed);
      const edits: string[] = [];
      for (let i = 0, n = 1 + Math.floor(random() * 3); i < n; i++) {
        const edit = mutate(dir, random);
        if (edit) edits.push(edit);
      }
      if (edits.length === 0) continue;
      const result = affected({ cwd: dir, base: 'main' });
      const after = trace(dir);
      // A change to what the app does that the fingerprint misses: byakugan itself is wrong.
      if (after !== undefined && after !== baseTrace) {
        ran++;
        if (result.fingerprint === base) holes.push(`seed ${seed}: the app runs differently, the fingerprint did not move: ${edits.join(' | ')}`);
        else if (!result.affected) holes.push(`seed ${seed}: the app runs differently, git mode says unaffected: ${edits.join(' | ')}`);
      }
      if (result.fingerprint === base) continue;
      moved++;
      if (!result.affected) holes.push(`seed ${seed}: ${edits.join(' | ')}`);
    }
    t.diagnostic(`${moved} seeds moved the fingerprint, ${ran} changed what the app does`);
    assert.deepEqual(holes, []);
    assert.ok(ran > (to - from + 1) / 10 || to - from < 20, `only ${ran} edits changed what the app does`);
    // The edits must bite, or the test proves nothing.
    assert.ok(moved > (to - from + 1) / 4 || to - from < 20, `only ${moved} edits moved the fingerprint`);
  });
});
