import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { format, type Options } from 'prettier';
import { affected, analyze, parseModule } from '../src/index.ts';
import { app, git } from './helpers.ts';
import { FILES, mutate, rng } from './seeded.ts';

/**
 * byakugan builds fragment text from the syntax tree (`canonicalText` in parse.ts), so running a
 * formatter must not move the fingerprint. This test checks that against Prettier: for each seed it
 * applies the random edits of the differential test, commits, formats every file with options the
 * seed picks, and expects the same fingerprint, the same live fragments and "unaffected" from git
 * mode. A failure prints the seed, the options and where the canonical text of each fragment
 * differs; rerun one with BYAKUGAN_SEEDS=42-42.
 *
 * What is not formatted, on purpose:
 * - `node_modules`: package files keep their raw text (`sourceText` in parse.ts). They change only
 *   with the package, and nobody formats them.
 * - `.css`: stylesheets are hashed whole, byte for byte. byakugan has no CSS parser, a build without
 *   a minifier emits the stylesheet as written, and Tailwind scans the text.
 * - `.json`: tsconfig.json and imported JSON are hashed whole too (package.json is parsed only
 *   with a lockfile). A JSON file can also be served as it is (`public/`, `?url`), where its
 *   bytes matter.
 * - JSX text that Prettier rewrites in a way the JSX compiler sees (see `src/styled.tsx` below).
 */
const EXTRA: Record<string, string | object> = {
  // Constructs a formatter rewrites: quotes, parens, numbers, long lines, JSX text, comments.
  'byakugan.json': { entry: ['src/main.ts', 'src/styled.tsx'] },
  'src/hooks.ts': 'export const useMemo = <T,>(f: () => T, _deps: unknown[]): T => f();\n',
  'src/styled.tsx': [
    "'use client';",
    '/*! legal note */',
    "import { useMemo } from './hooks';",
    '// a plain comment',
    "const config = { 'plain': 1, 'with-dash': 2, nested: { \"double\": \"q\", 'single': 'it\\'s' }, [`k${1}`]: 0 };",
    'export const Card = ({ title, items, on }: { title: string; items: string[]; on?: boolean }) => <section className="card" data-x=\'y\' style={{ color: on ? \'red\' : "blue", margin: 0 }}>',
    '  <h1>{title}</h1>',
    // JSX text that Prettier can wrap without changing what the JSX compiler emits. Two rewrites of
    // JSX text do change it, and byakugan counts both on purpose, so the project avoids them:
    // `a   b` becomes `a b`, and text next to an expression, as in `{a} and {b}`, gets split into
    // `{a}{" "}` and `and{" "}`, which makes more children. The JSX text rows of parse.test.ts pin
    // both.
    '      some text that is long enough to wrap when the print width is small, really',
    '  {items.map((item, i) => <p key={i} onClick={() => console.log(item)} title={`${item} of ${items.length}`}>{item}</p>)}',
    '  {/* a JSX comment */}',
    '  {on && <span>on</span>}',
    '</section>;',
    "export const pick = (a: number, b: number) => a > b ? a > 10 ? 'big' : 'mid' : b > 10 ? 'b-big' : 'small';",
    "export function long(first: string, second: number, third: boolean, fourth: string[], fifth?: Record<string, number>) { 'use strict'; return [first, second, third, fourth, fifth, config].filter(x => x !== undefined).map(x => String(x)).join(', '); }",
    'export const hex = 0XFF + 1.50 + 1E3 + .5 + 5. + 0b11;',
    "export type Union = 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h' | 'i' | 'j' | 'k' | 'l' | 'm';",
    "export const tpl = `line ${hex} and ${long('a', 1, true, [])}`;",
    'export const chained = Promise.resolve(1).then(x => x + 1).then(x => x * 2).catch(() => 0).finally(() => undefined);',
    'export const memo = useMemo(() => (1 + 2) * 3, []);',
    'export const mixed = (a: number, b: number, c?: number) => (a && b || c) ?? 0;',
    'export const pure = /* #__PURE__ */ Object.freeze({ a: 1 });',
    'export const object = () => ({ a: 1 });',
    'export const neg = (-1) ** 2;',
    "export enum Mode { Off = 'off', On = \"on\" }",
    'export abstract class Base<T> { protected constructor(private readonly value: T) {} abstract get(): T; static make = () => 1 }',
    'export function guarded(x: unknown) {',
    '  // @ts-expect-error untyped on purpose',
    '  return x.y',
    '}',
  ].join('\n') + '\n',
};

/** Prettier options picked by the seed, from the options that change how code is printed. */
const optionsFor = (random: () => number): Options => {
  const pick = <T,>(list: T[]): T => list[Math.floor(random() * list.length)];
  return {
    printWidth: pick([40, 80, 200]),
    tabWidth: pick([2, 4, 8]),
    useTabs: pick([false, true]),
    semi: pick([true, false]),
    singleQuote: pick([false, true]),
    jsxSingleQuote: pick([false, true]),
    quoteProps: pick(['as-needed', 'consistent', 'preserve']),
    trailingComma: pick(['none', 'es5', 'all']),
    bracketSpacing: pick([true, false]),
    bracketSameLine: pick([false, true]),
    objectWrap: pick(['preserve', 'collapse']),
    arrowParens: pick(['always', 'avoid']),
    experimentalTernaries: pick([false, true]),
    endOfLine: pick(['lf', 'crlf']),
  };
};

const FORMATTED = /\.tsx?$/;

/** Each fragment's canonical text, by fragment id, the way `moduleFragments` names them. */
const fragmentTexts = (file: string, source: string): Map<string, string> => {
  const out = new Map<string, string>();
  const { module } = parseModule(file, source);
  if (module.kind === 'opaque') return out.set('', module.content.toString());
  for (const [name, decl] of module.decls) out.set(name, decl.text);
  for (const [name, binding] of module.imports) out.set(`import:${name}`, binding.text);
  for (const [name, entry] of module.exports) if (entry.text) out.set(`export:${name}`, entry.text);
  for (const star of module.stars) out.set(`export*:${star.source}`, star.text);
  if (module.effects.text) out.set('<module>', module.effects.text);
  if (module.types.text) out.set('<types>', module.types.text);
  return out;
};

/** Where two texts first differ, with some context on each side. */
const firstDifference = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const from = Math.max(0, i - 60);
  return `    before: …${a.slice(from, i + 80)}…\n    after:  …${b.slice(from, i + 80)}…`;
};

describe('formatting with Prettier', () => {
  const [from, to] = (process.env.BYAKUGAN_SEEDS ?? '1-12').split('-').map(Number);

  test(`seeds ${from} to ${to}: formatting the project leaves the fingerprint and git mode alone`, async t => {
    const dir = app({ ...FILES, ...EXTRA }, { repo: true });
    const failures: string[] = [];
    let formatted = 0;
    for (let seed = from; seed <= to; seed++) {
      git(dir, 'checkout', '-q', '-f', 'main');
      git(dir, 'clean', '-qfd');
      git(dir, 'checkout', '-q', '-B', 'seed');
      const random = rng(seed);
      const edits: string[] = [];
      for (let i = 0, n = Math.floor(random() * 3); i < n; i++) {
        const edit = mutate(dir, random);
        if (edit) edits.push(edit);
      }
      git(dir, 'add', '-A', '-f');
      git(dir, 'commit', '-q', '--allow-empty', '-m', `seed ${seed}`);
      const before = analyze({ cwd: dir });
      // An edit can leave an import that does not resolve, which git mode reports on every run.
      const reasons = (r: ReturnType<typeof affected>) => r.reasons.map(reason => `${reason.key}: ${reason.detail}`).sort();
      const baseline = reasons(affected({ cwd: dir, base: 'HEAD' }));
      const options = optionsFor(rng(seed * 7919));
      const sources = new Map<string, string>();
      for (const file of git(dir, 'ls-files').split('\n').filter(f => FORMATTED.test(f) && !f.startsWith('node_modules/'))) {
        const path = join(dir, file);
        const source = readFileSync(path, 'utf8');
        let next: string;
        try {
          next = await format(source, { ...options, filepath: path });
        } catch {
          continue; // An edit broke the syntax; byakugan hashes such a file whole, Prettier cannot format it.
        }
        if (next === source) continue;
        sources.set(file, source);
        writeFileSync(path, next);
        formatted++;
      }
      const after = analyze({ cwd: dir });
      const result = reasons(affected({ cwd: dir, base: 'HEAD' }));
      const added = result.filter(r => !baseline.includes(r));
      if (after.fingerprint() === before.fingerprint() && added.length === 0) continue;
      const lines = [`seed ${seed}, edits: ${edits.join(' | ') || 'none'}`, `  options: ${JSON.stringify(options)}`];
      if (added.length > 0) lines.push(`  git mode: affected by ${added.join(', ')}`);
      const keys = new Set([...before.live.keys(), ...after.live.keys()]);
      for (const key of [...keys].sort()) {
        const a = before.live.get(key);
        const b = after.live.get(key);
        if (a?.hash === b?.hash) continue;
        lines.push(`  ${key}: ${!a ? 'became live' : !b ? 'left the graph' : 'hash changed'}`);
        const [fileKey, id = ''] = key.split('#');
        const source = sources.get(fileKey);
        if (!a || !b || source === undefined) continue;
        const was = fragmentTexts(fileKey, source).get(id);
        const now = fragmentTexts(fileKey, readFileSync(join(dir, fileKey), 'utf8')).get(id);
        if (was !== undefined && now !== undefined) lines.push(firstDifference(was, now));
      }
      failures.push(lines.join('\n'));
    }
    t.diagnostic(`${formatted} files reformatted`);
    assert.equal(failures.length, 0, `formatting moved byakugan's result:\n${failures.join('\n')}`);
    // The formatter must rewrite files, or the test proves nothing.
    assert.ok(formatted > (to - from + 1) * 10, `only ${formatted} files changed under Prettier`);
  });
});
