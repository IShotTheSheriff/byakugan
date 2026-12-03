import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { bunPreloads } from './bunfig.ts';
import { readText } from './fs.ts';
import { manifestMismatch, type AffectedReason, type Manifest } from './affected.ts';
import { parseNodeId, type UsageGraph } from './graph.ts';
import { globMatcher, safeGlob } from './glob.ts';
import { isConfigEntry, type Project } from './project.ts';
import { isInNodeModules, Resolver } from './resolve.ts';

const CONFIG_EXT = '{ts,mts,cts,js,mjs,cjs}';

/** Test runner and Storybook configs and setup files: every test or story loads them, so a change there reaches them all. */
const RUNNER_FILES = [
  `{vitest,vite,jest,playwright}.config.${CONFIG_EXT}`,
  `vitest.{workspace,setup}.${CONFIG_EXT}`,
  `{jest,test}.setup.${CONFIG_EXT}`,
  `setupTests.${CONFIG_EXT}`,
  // Storybook loads main and preview for every story: decorators, global styles, addons.
  '.storybook/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}',
];

export interface EachProject {
  project: Project;
  /** Files `patterns` match: one verdict each. */
  each: string[];
}

/**
 * The project with the files `patterns` match as its entries, for one verdict per file, such as
 * per test or per story. Framework routes are dropped, since a test does not load them. Config
 * entries and test runner files stay: every matched file depends on them.
 */
export const eachProject = (project: Project, patterns: string[]): EachProject => {
  const ignore = ['**/node_modules/**', '**/.git/**'];
  const each = safeGlob(patterns, { cwd: project.dir, boundary: project.repo, ignore }).sort();
  const runner = safeGlob(RUNNER_FILES, { cwd: project.dir, boundary: project.repo, ignore });
  const bun = bunTestSetup(project, each);
  const shared = [...project.entries.filter(isConfigEntry), ...runner, ...bun.preloads].filter(f => !each.includes(f));
  return {
    project: {
      ...project,
      entries: [...new Set([...each, ...shared])].sort(),
      entryPatterns: [...project.entryPatterns, ...patterns, ...RUNNER_FILES],
      inputs: [...new Set([...project.inputs, ...bun.configs])].sort(),
      namedFiles: [...new Set([...project.namedFiles, ...bun.named])].sort(),
      eachBlind: [...(project.eachBlind ?? []), ...bun.blind],
    },
    each,
  };
};

/**
 * Bun's test settings for the matched files. `bun test` reads `bunfig.toml` from the directory it
 * runs in, which may be any directory from a test file's own up to the repository root (a package,
 * a workspace root). Every `bunfig.toml` on those paths is an input, so a change to one reaches
 * every file. Their `preload` and `[test] preload` files run before every test, so they are shared
 * entries like `RUNNER_FILES`. Each path where a `bunfig.toml` could be is a named file, so deleting
 * one counts. A bunfig byakugan cannot read, or a preload it cannot resolve, goes to `blind`: then a
 * change reaches every file.
 */
const bunTestSetup = (project: Project, each: string[]) => {
  const repo = project.repo;
  const insideRepo = (path: string) => path === repo || path.startsWith(repo + sep);
  const key = (path: string) => relative(repo, path).split(sep).join('/');
  const dirs = new Set<string>();
  for (const file of each) {
    for (let dir = dirname(file); insideRepo(dir) && !dirs.has(dir); dir = dirname(dir)) {
      dirs.add(dir);
      if (dir === repo) break;
    }
  }
  const out = { configs: [] as string[], preloads: [] as string[], named: [] as string[], blind: [] as string[] };
  let resolver: Resolver | undefined;
  for (const dir of [...dirs].sort()) {
    const config = join(dir, 'bunfig.toml');
    out.named.push(config);
    let real: string;
    try {
      real = realpathSync(config);
    } catch {
      continue;
    }
    if (!insideRepo(real)) {
      out.blind.push(`${key(config)} points outside the repository, so its preload files are unknown`);
      continue;
    }
    const text = readText(real);
    if (text === undefined) {
      out.blind.push(`${key(config)} is not a regular file, so its preload files are unknown`);
      continue;
    }
    out.configs.push(config);
    const read = bunPreloads(text);
    if ('error' in read) {
      out.blind.push(`${key(config)} cannot be read (${read.error}), so its preload files are unknown`);
      continue;
    }
    for (const specifier of read.preload) {
      resolver ??= new Resolver();
      const found = new Set(resolver.resolve(specifier, config));
      // Bun also takes `setup.ts` as a path next to the bunfig.
      if (!/^[./]/.test(specifier)) for (const file of resolver.resolve(`./${specifier}`, config)) found.add(file);
      if (found.size === 0) out.blind.push(`${key(config)}: cannot resolve preload "${specifier}"`);
      for (const file of found) {
        if (insideRepo(file) || isInNodeModules(file)) out.preloads.push(file);
        else out.blind.push(`${key(config)}: preload "${specifier}" is outside the repository`);
      }
    }
  }
  return out;
};

export interface EachResult {
  /** A change reaches every file, through a config, an input or something with no chain. */
  all: boolean;
  /** Matched files a change reaches, relative keys, sorted. All of them when `all`. */
  files: string[];
}

/**
 * Which of `each` the reasons reach. Walks the graph backwards from each changed fragment, over
 * every node that reached it, not only the first, up to the roots. A root that is one of `each`
 * is reached, and the walk goes on past it, since another matched file may import it; any other root (a config entry, an input, a tracked package version) reaches all.
 * `reasons` are git mode's `reasons` plus its `entryReasons`.
 */
export const entriesReaching = (graph: UsageGraph, reasons: AffectedReason[], each: string[], patterns: string[]): EachResult => {
  const eachSet = new Set(each);
  const matches = globMatcher(patterns.map(p => p.replace(/^\.\//, '')));
  const everything = (): EachResult => ({ all: true, files: each.map(f => graph.fileKey(f)).sort() });
  if ((graph.project.eachBlind ?? []).length > 0) return everything();
  const reached = new Set<string>();
  const seen = new Set<string>();
  for (const reason of reasons) {
    // A deleted test file needs no run.
    if (reason.detail.startsWith('deleted') && matchesProjectPath(graph, reason.key, matches)) continue;
    const starts = startNodes(graph, reason);
    if (!starts) return everything();
    const stack = [...starts];
    while (stack.length > 0) {
      const id = stack.pop() as string;
      if (seen.has(id)) continue;
      seen.add(id);
      if (graph.parents.get(id) === null) {
        const { kind, file } = parseNodeId(id);
        if (kind === 'S' && eachSet.has(file)) reached.add(file);
        else return everything();
        // A test that another test imports is a root and a dependency at once: keep walking.
      }
      for (const from of graph.reachedFrom.get(id) ?? []) stack.push(from);
    }
  }
  return { all: false, files: [...reached].map(f => graph.fileKey(f)).sort() };
};

/** `reason.key` is a repository-relative key; `patterns` are relative to the project directory. */
const matchesProjectPath = (graph: UsageGraph, key: string, matches: (path: string) => boolean) => {
  const prefix = graph.fileKey(graph.project.dir);
  const path = prefix && key.startsWith(`${prefix}/`) ? key.slice(prefix.length + 1) : key;
  return matches(path);
};

/** Graph nodes a reason starts from, or undefined when it has none and so reaches everything. */
const startNodes = (graph: UsageGraph, reason: AffectedReason): string[] | undefined => {
  const vias = graph.fragmentVias.get(reason.key);
  if (vias) return [...vias];
  if (reason.wantedBy) return reason.wantedBy;
  if (reason.chain.length > 0) return [reason.chain[reason.chain.length - 1]];
  if (reason.kind === 'dependency') {
    const out: string[] = [];
    for (const [key, set] of graph.fragmentVias) if (key.startsWith(`npm:${reason.key}/`) || key.startsWith(`npm:${reason.key}#`)) out.push(...set);
    return out.length > 0 ? out : undefined;
  }
};

/**
 * The strongly connected components of the part of the graph `roots` reach, in topological order:
 * a component comes after every component with an edge into it. Tarjan's algorithm, iterative, so
 * a deep graph cannot overflow the stack.
 */
const componentsInOrder = (roots: string[], forward: Map<string, string[]>): string[][] => {
  const indexOf = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];
  const frames: { id: string; next: number }[] = [];
  for (const root of roots) {
    if (indexOf.has(root)) continue;
    indexOf.set(root, indexOf.size);
    low.set(root, indexOf.size - 1);
    stack.push(root);
    onStack.add(root);
    frames.push({ id: root, next: 0 });
    while (frames.length > 0) {
      const frame = frames[frames.length - 1];
      const tos = forward.get(frame.id) ?? [];
      if (frame.next < tos.length) {
        const to = tos[frame.next++];
        if (!indexOf.has(to)) {
          indexOf.set(to, indexOf.size);
          low.set(to, indexOf.size - 1);
          stack.push(to);
          onStack.add(to);
          frames.push({ id: to, next: 0 });
        } else if (onStack.has(to)) {
          low.set(frame.id, Math.min(low.get(frame.id) as number, indexOf.get(to) as number));
        }
        continue;
      }
      frames.pop();
      const parent = frames[frames.length - 1];
      if (parent) low.set(parent.id, Math.min(low.get(parent.id) as number, low.get(frame.id) as number));
      if (low.get(frame.id) !== indexOf.get(frame.id)) continue;
      const component: string[] = [];
      for (;;) {
        const id = stack.pop() as string;
        onStack.delete(id);
        component.push(id);
        if (id === frame.id) break;
      }
      components.push(component);
    }
  }
  // Tarjan finishes a component after every component it reaches.
  return components.reverse();
};

/**
 * Per matched file, a fingerprint of the fragments that file reaches: its own slice of the graph.
 * A fragment that a config entry, an input or a tracked package version reaches belongs to every
 * file, as in `entriesReaching`.
 *
 * Root sets flow forward over the graph as bitsets, one bit per matched file plus one for "every
 * file", in one pass over its cycles in topological order. Then each fragment joins the
 * fingerprint of every file whose bit one of its vias holds.
 */
export const eachFingerprints = (graph: UsageGraph, each: string[]): Record<string, string> => {
  const index = new Map(each.map((file, i) => [file, i]));
  const everyone = each.length;
  const words = (each.length + 32) >>> 5;
  const forward = new Map<string, string[]>();
  for (const [id, froms] of graph.reachedFrom) {
    for (const from of froms) {
      const list = forward.get(from);
      if (list) list.push(id);
      else forward.set(from, [id]);
    }
  }
  const rootBits = new Map<string, number>();
  for (const [id, parent] of graph.parents) {
    if (parent !== null) continue;
    const { kind, file } = parseNodeId(id);
    rootBits.set(id, kind === 'S' ? (index.get(file) ?? everyone) : everyone);
  }
  // Every node of a cycle reaches every other, so a component shares one set. Components in
  // topological order settle in one pass. Pushing nodes until nothing grew outgrew the largest
  // array V8 allows on a monorepo with 1,114 test files, and sweeping until nothing grew took
  // over 3,000 passes there, through long import cycles.
  const sets = new Map<string, Uint32Array>();
  const components = componentsInOrder([...rootBits.keys()], forward);
  for (const component of components) {
    // Predecessors pushed into members one by one; the component takes the union.
    const set = new Uint32Array(words);
    for (const id of component) {
      const pushed = sets.get(id);
      if (pushed) for (let w = 0; w < words; w++) set[w] |= pushed[w];
      const bit = rootBits.get(id);
      if (bit !== undefined) set[bit >>> 5] |= 1 << (bit & 31);
    }
    for (const id of component) sets.set(id, set);
    for (const id of component) {
      for (const to of forward.get(id) ?? []) {
        let target = sets.get(to);
        if (target === set) continue;
        if (!target) sets.set(to, (target = new Uint32Array(words)));
        for (let w = 0; w < words; w++) target[w] |= set[w];
      }
    }
  }
  const hashes = each.map(() => createHash('sha256'));
  const merged = new Uint32Array(words);
  for (const key of [...graph.live.keys()].sort()) {
    merged.fill(0);
    for (const via of graph.fragmentVias.get(key) ?? []) {
      const set = sets.get(via);
      if (set) for (let w = 0; w < words; w++) merged[w] |= set[w];
    }
    const line = `${key}\0${graph.live.get(key)?.hash ?? ''}\n`;
    const all = (merged[everyone >>> 5] & (1 << (everyone & 31))) !== 0;
    for (let i = 0; i < each.length; i++) if (all || (merged[i >>> 5] & (1 << (i & 31))) !== 0) hashes[i].update(line);
  }
  return Object.fromEntries(each.map((file, i) => [graph.fileKey(file), hashes[i].digest('hex')]));
};

/**
 * Which of `each` differ from a manifest written with `hash --each`: the files whose own
 * fingerprint moved, and files the manifest does not know. Exact where `entriesReaching` has to
 * give up: a fragment a file no longer uses is gone from the graph, so no walk starts from it.
 */
export const eachSinceManifest = (graph: UsageGraph, each: string[], base: Manifest): EachResult => {
  const head = eachFingerprints(graph, each);
  const files = Object.keys(head).sort();
  // An import that does not resolve hides what is behind it from every file.
  const blind = graph.unresolved.some(u => !u.type && graph.isProjectImport(u)) || (graph.project.eachBlind ?? []).length > 0;
  if (blind || manifestMismatch(graph, base) || !base.each) return { all: true, files };
  return { all: false, files: files.filter(file => base.each?.[file] !== head[file]) };
};
