import { relative, sep } from 'node:path';
import type { AffectedResult, IgnoredChange } from './affected.ts';
import { readText } from './fs.ts';
import { parseNodeId, type UsageGraph } from './graph.ts';
import { isInNodeModules } from './resolve.ts';
import { toolVersion } from './version.ts';

export const EXPLAIN_VERSION = 1;

/**
 * - `entry`: a file the app starts from. `input`: a file or package version read without an import.
 * - `module`: the file runs. `export`: an export something asks for (`*` for all of them).
 * - `binding`: a declaration or import binding inside a file that live code names.
 * - `type-export`, `type-binding`: the same, reached only through types.
 * - `pattern`: a computed `import()`, between its importers and the files it matches.
 */
export type ExplainNodeKind = 'entry' | 'input' | 'module' | 'export' | 'binding' | 'type-export' | 'type-binding' | 'pattern';

export interface ExplainFile {
  /** Root-relative path, or `npm:<package>/<path>`. */
  key: string;
  /** Set for files inside node_modules. */
  package?: string;
}

export interface ExplainNode {
  kind: ExplainNodeKind;
  /** Index into `files`. */
  file: number;
  /** The export or binding. `*` on an export means all of them. */
  name?: string;
  /** For an import binding: the specifier it imports from. */
  source?: string;
  /** The binding comes from `import type`. */
  typeImport?: true;
  /** Index of the node that reached it first. Following it leads to a root by the shortest chain. Roots have none. */
  parent?: number;
  /** Live code asks for it, and the walk never entered it: the file has no such export or binding. */
  missing?: true;
}

export interface ExplainFragment {
  /** The key the fingerprint and the manifest use: `<file>#<fragment>`, or the file key for a whole file. */
  key: string;
  /** Index into `files`. Absent for fragments with no file: environment variables and package versions. */
  file?: number;
  hash: string;
  /** First line of the declaration in the file, from 1. Only for declarations in project files. */
  line?: number;
  /** Indexes of the nodes that make it live. */
  via: number[];
}

export interface ExplainReason {
  kind: string;
  key: string;
  detail: string;
  /** Node indexes from a root down to the change. Empty when the change has no place in the graph. */
  chain: number[];
  /** For a changed fragment that is not live: every node that would use it. */
  wantedBy?: number[];
}

/**
 * The whole graph of one run, for a viewer. A manifest holds only what a comparison needs; this
 * holds every node and every edge, so a tool can draw why each fragment is live without the
 * repository at hand.
 */
export interface Explain {
  version: number;
  byakugan: string;
  /** The app's directory, relative to the repository root. `.` for the root itself. */
  app: string;
  framework: string;
  mode: 'behavior' | 'strict';
  fingerprint: string;
  files: ExplainFile[];
  nodes: ExplainNode[];
  /** Node indexes nothing reached: the entries and the inputs. A graph has many. */
  roots: number[];
  /** `[from, to]`: node `from` asks for node `to`. Every edge, not only the shortest chains. */
  edges: Array<[from: number, to: number]>;
  fragments: ExplainFragment[];
  /** Set by `affected --explain`. */
  affected?: { affected: boolean; base?: string; reasons: ExplainReason[]; ignored: IgnoredChange[] };
  warnings: string[];
}

const KINDS: Record<string, ExplainNodeKind> = { I: 'input', M: 'module', S: 'export', D: 'binding', T: 'type-export', Y: 'type-binding', context: 'pattern' };

const posix = (path: string) => (sep === '/' ? path : path.split(sep).join('/'));

/** Offsets where each line of `text` starts. */
const lineStarts = (text: string): number[] => {
  const out = [0];
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) out.push(at + 1);
  return out;
};

/** The line (from 1) that holds `offset`. */
const lineAt = (starts: number[], offset: number): number => {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
};

/** Every node and edge of `graph`, with the verdict of `result` when the run compared two sides. */
export const createExplain = (graph: UsageGraph, result?: AffectedResult): Explain => {
  const files: ExplainFile[] = [];
  const fileIndex = new Map<string, number>();
  const fileOf = (key: string, pkg?: string): number => {
    let index = fileIndex.get(key);
    if (index === undefined) {
      index = files.length;
      files.push(pkg ? { key, package: pkg } : { key });
      fileIndex.set(key, index);
    }
    return index;
  };
  const absolute = (file: string) => {
    const pkg = isInNodeModules(file) ? graph.files.get(file)?.package?.name : undefined;
    return fileOf(graph.fileKey(file), pkg);
  };

  const nodes: ExplainNode[] = [];
  const nodeIndex = new Map<string, number>();
  const describe = (id: string): ExplainNode => {
    const { file, name } = parseNodeId(id);
    const kind: string = parseNodeId(id).kind;
    // A pattern's id holds an absolute path with `*` for each computed part.
    if (kind === 'context') return { kind: 'pattern', file: fileOf(posix(relative(graph.project.root, file))) };
    if (kind === 'I') return { kind: 'input', file: file.startsWith('npm:') ? fileOf(file, file.slice(4)) : absolute(file) };
    const node: ExplainNode = { kind: KINDS[kind], file: absolute(file) };
    if (name !== undefined) node.name = name;
    if (kind === 'S' && name === '*' && graph.parents.get(id) === null) node.kind = 'entry';
    if (kind === 'D' || kind === 'Y') {
      const module = graph.module(file);
      const binding = module?.kind === 'esm' && name !== undefined ? module.imports.get(name) : undefined;
      if (binding) node.source = binding.source;
      if (binding?.type) node.typeImport = true;
    }
    if (!graph.parents.has(id)) node.missing = true;
    return node;
  };
  const indexOf = (id: string): number => {
    let index = nodeIndex.get(id);
    if (index === undefined) {
      index = nodes.length;
      nodeIndex.set(id, index);
      nodes.push(describe(id));
    }
    return index;
  };

  // Roots come first in `nodes`, and entries before inputs in `roots`.
  const roots: number[] = [];
  for (const [id, parent] of graph.parents) if (parent === null) roots.push(indexOf(id));
  roots.sort((a, b) => Number(nodes[a].kind !== 'entry') - Number(nodes[b].kind !== 'entry') || a - b);
  for (const [id, parent] of graph.parents) if (parent !== null) nodes[indexOf(id)].parent = indexOf(parent);

  const edges: Array<[number, number]> = [];
  const link = (id: string) => {
    const to = indexOf(id);
    for (const via of graph.reachedFrom.get(id) ?? []) edges.push([indexOf(via), to]);
  };
  // Every name live code mentions that is not a top-level binding (a local, a global, a JSX tag)
  // is a node the walk asked for and never entered. They are half the graph and explain nothing,
  // so only the ones a reason names are kept.
  const entered = (id: string) => graph.parents.has(id) || (parseNodeId(id).kind as string) === 'context';
  for (const id of graph.reachedFrom.keys()) if (entered(id)) link(id);
  const reasons: ExplainReason[] = (result?.reasons ?? []).map(r => {
    for (const id of [...r.chain, ...(r.wantedBy ?? [])]) if (!nodeIndex.has(id)) link(id);
    return { kind: r.kind, key: r.key, detail: r.detail, chain: r.chain.map(indexOf), ...(r.wantedBy ? { wantedBy: r.wantedBy.map(indexOf) } : {}) };
  });
  // A node the walk never entered still has a place in a chain: under the first node that asked for it.
  const firstAsker = new Map<number, number>();
  for (const [from, to] of edges) if (!firstAsker.has(to)) firstAsker.set(to, from);
  const rootSet = new Set(roots);
  nodes.forEach((node, index) => {
    if (node.parent === undefined && !rootSet.has(index) && firstAsker.has(index)) node.parent = firstAsker.get(index);
  });

  const starts = new Map<string, number[] | undefined>();
  const lineOf = (file: string, fragment: string): number | undefined => {
    if (!file || isInNodeModules(file)) return;
    const module = graph.module(file);
    const decl = module?.kind === 'esm' ? module.decls.get(fragment) : undefined;
    if (!decl) return;
    if (!starts.has(file)) {
      const text = readText(file);
      starts.set(file, text === undefined ? undefined : lineStarts(text));
    }
    const table = starts.get(file);
    return table && lineAt(table, decl.start);
  };

  const fragments: ExplainFragment[] = [];
  for (const key of [...graph.live.keys()].sort()) {
    const live = graph.live.get(key);
    if (!live) continue;
    const fragment: ExplainFragment = { key, hash: live.hash, via: [...(graph.fragmentVias.get(key) ?? [live.via])].map(indexOf) };
    if (live.file) {
      fragment.file = absolute(live.file);
      const hash = key.indexOf('#');
      const line = hash === -1 ? undefined : lineOf(live.file, key.slice(hash + 1));
      if (line !== undefined) fragment.line = line;
    }
    fragments.push(fragment);
  }

  const explain: Explain = {
    version: EXPLAIN_VERSION,
    byakugan: toolVersion(),
    app: graph.fileKey(graph.project.dir) || '.',
    framework: graph.project.framework,
    mode: graph.project.config.mode ?? 'behavior',
    fingerprint: graph.fingerprint(),
    files,
    nodes,
    roots,
    edges,
    fragments,
    warnings: graph.warnings,
  };
  if (result) {
    explain.affected = {
      affected: result.affected,
      ...(result.base ? { base: result.base } : {}),
      reasons,
      ignored: result.ignored,
    };
    explain.warnings = result.warnings;
  }
  return explain;
};

/** The same text `describeNode` prints, from the file alone. */
export const explainLabel = (explain: Explain, index: number): string => {
  const node = explain.nodes[index];
  const key = explain.files[node.file].key;
  switch (node.kind) {
    case 'input':
      return `${key} (input)`;
    case 'entry':
      return `${key} (entry)`;
    case 'module':
      return `${key} (runs)`;
    case 'pattern':
      return `${key} (pattern)`;
    case 'export':
      return node.name === '*' ? `${key} › all exports` : `${key} › ${node.name}`;
    case 'type-export':
      return node.name === '*' ? `${key} › all exports (types)` : `${key} › ${node.name} (type)`;
    default: {
      const suffix = node.kind === 'type-binding' ? ' (type)' : '';
      return node.source === undefined ? `${key}#${node.name}${suffix}` : `${key}#${node.name} (${node.typeImport ? 'type ' : ''}import from "${node.source}")${suffix}`;
    }
  }
};

/** Node indexes from a root down to `index`, by the shortest chain. */
export const explainChain = (explain: Explain, index: number): number[] => {
  const out: number[] = [];
  let current: number | undefined = index;
  while (current !== undefined && out.length <= explain.nodes.length) {
    out.push(current);
    current = explain.nodes[current].parent;
  }
  return out.reverse();
};

export const readExplain = (text: string): Explain => {
  const json = JSON.parse(text) as Explain | null;
  if (!json || typeof json !== 'object' || !Array.isArray(json.nodes) || !Array.isArray(json.edges) || !Array.isArray(json.fragments)) throw new Error('not a byakugan explain file');
  if (json.version !== EXPLAIN_VERSION) throw new Error(`the explain file has format ${json.version} and this byakugan reads format ${EXPLAIN_VERSION}; write a new one`);
  return json;
};
