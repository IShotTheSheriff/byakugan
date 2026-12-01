import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readText } from './fs.ts';

/** Where `byakugan view <pull request>` keeps the runs it downloads, under the repository root. */
export const RUNS_DIR = join('tmp', 'byakugan');
export const DEFAULT_ARTIFACT = 'byakugan-explain';
/** What a downloaded run knows about where it came from. Written by byakugan, next to the explain files. */
export const RUN_META = 'byakugan-run.json';
/** The verdict of each explain file, read once from the file and kept beside it: the files can be tens of MB. */
export const RUN_VERDICTS = 'byakugan-verdicts.json';

/** What `affected --explain` decided for one app. Absent for a file written without a comparison. */
export interface Verdict {
  affected: boolean;
  /** Changes that reach the app. */
  changes: number;
  /** Changed files the app does not use. */
  ignored: number;
}

export interface RunMeta {
  repo: string;
  runId: number;
  runUrl: string;
  sha: string;
  branch?: string;
  pr?: number;
  prUrl?: string;
  title?: string;
  /** When CI made the artifact. */
  created?: string;
  downloaded: string;
}

export interface SavedRun {
  /** The directory name under `tmp/byakugan`, which is also the run's id in the viewer. */
  id: string;
  meta?: RunMeta;
  /** Explain files in the directory, by name. */
  files: string[];
  /** By file name, only for files from `affected --explain`. Filled by `listRuns(root, { verdicts: true })`. */
  verdicts?: Record<string, Verdict>;
  /** Newest first: the time CI made it, or the directory's time for runs written locally. */
  time: number;
}

/** Runs `gh` with arguments, never through a shell, and returns its stdout. */
export type Gh = (args: string[]) => string;

export const gh: Gh = args => {
  const result = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.error) {
    throw new Error((result.error as { code?: string }).code === 'ENOENT' ? 'gh is not installed. Get it from https://cli.github.com and run gh auth login' : result.error.message);
  }
  if (result.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${(result.stderr || result.stdout).trim().split('\n').slice(-3).join(' ')}`);
  return result.stdout;
};

const REPO = /^[\w.-]+\/[\w.-]+$/;

/** What a `view` target asks to download: a pull request or one workflow run. Undefined when it is neither. */
export const parseRunTarget = (target: string): { repo?: string; pr?: number; runId?: number } | undefined => {
  const number = /^#?(\d{1,9})$/.exec(target);
  if (number) return { pr: Number(number[1]) };
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return;
  }
  if (url.protocol !== 'https:') return;
  const parts = url.pathname.split('/').filter(Boolean);
  const repo = `${parts[0]}/${parts[1]}`;
  if (parts.length < 4 || !REPO.test(repo)) return;
  // A GitHub Enterprise address needs gh to know the host, which `--repo HOST/OWNER/REPO` tells it.
  const full = url.hostname === 'github.com' ? repo : `${url.hostname}/${repo}`;
  if (parts[2] === 'pull' && /^\d{1,9}$/.test(parts[3])) return { repo: full, pr: Number(parts[3]) };
  if (parts[2] === 'actions' && parts[3] === 'runs' && /^\d{1,15}$/.test(parts[4] ?? '')) return { repo: full, runId: Number(parts[4]) };
  return;
};

const json = <T>(text: string): T => JSON.parse(text) as T;

interface ArtifactList {
  artifacts: { name: string; expired: boolean; created_at: string }[];
}

/**
 * Downloads the explain files of a pull request's newest run, or of one run, into
 * `<root>/tmp/byakugan/<id>` and returns that id. A run downloaded before is not downloaded again.
 */
export const fetchRun = (
  root: string,
  target: { repo?: string; pr?: number; runId?: number },
  options: { artifact?: string; gh?: Gh; log?: (line: string) => void } = {}
): string => {
  const run = options.gh ?? gh;
  const log = options.log ?? (() => {});
  const artifact = options.artifact ?? DEFAULT_ARTIFACT;
  const repo = target.repo ?? json<{ nameWithOwner: string }>(run(['repo', 'view', '--json', 'nameWithOwner'])).nameWithOwner;
  const host = repo.split('/').length === 3 ? repo.split('/')[0] : 'github.com';
  const api = (path: string) => (host === 'github.com' ? ['api', path] : ['api', '--hostname', host, path]);
  const apiRepo = repo.split('/').slice(-2).join('/');

  let pr: { number: number; title: string; url: string; headRefOid: string; headRefName: string } | undefined;
  if (target.pr !== undefined) pr = json(run(['pr', 'view', String(target.pr), '--repo', repo, '--json', 'number,title,url,headRefOid,headRefName']));

  const artifactOf = (id: number) =>
    json<ArtifactList>(run(api(`repos/${apiRepo}/actions/runs/${id}/artifacts?name=${encodeURIComponent(artifact)}`))).artifacts.find(a => a.name === artifact && !a.expired);

  let runId = target.runId;
  let created: string | undefined;
  if (runId === undefined && pr) {
    // Runs of the pull request's head commit, newest first. The first one with the artifact wins.
    const runs = json<{ workflow_runs: { id: number }[] }>(run(api(`repos/${apiRepo}/actions/runs?head_sha=${pr.headRefOid}&per_page=50`))).workflow_runs;
    for (const r of runs) {
      const found = artifactOf(r.id);
      if (found) {
        runId = r.id;
        created = found.created_at;
        break;
      }
    }
    if (runId === undefined) {
      throw new Error(
        `no "${artifact}" artifact on the last commit of pull request ${pr.number} (${pr.headRefOid.slice(0, 7)}). Its CI may still be running, or the workflow does not upload the explain files (docs/ci.md, "Keep the graph of a run as an artifact")`
      );
    }
  }
  if (runId === undefined) throw new Error('nothing to download: give a pull request number or address, or a workflow run address');

  const info = json<{ id: number; html_url: string; head_sha: string; head_branch?: string; pull_requests?: { number: number }[] }>(run(api(`repos/${apiRepo}/actions/runs/${runId}`)));
  if (!pr && info.pull_requests?.length === 1) {
    try {
      pr = json(run(['pr', 'view', String(info.pull_requests[0].number), '--repo', repo, '--json', 'number,title,url,headRefOid,headRefName']));
    } catch {
      // The run is enough without its pull request.
    }
  }
  if (created === undefined) {
    const found = artifactOf(runId);
    if (!found) throw new Error(`run ${runId} has no "${artifact}" artifact, or it expired`);
    created = found.created_at;
  }

  const id = `${pr ? `pr-${pr.number}-` : ''}run-${runId}`;
  const store = join(root, RUNS_DIR);
  const dest = join(store, id);
  if (existsSync(join(dest, RUN_META))) {
    log(`run ${runId} is already in ${join(RUNS_DIR, id)}`);
    return id;
  }
  mkdirSync(store, { recursive: true });
  // The downloads are not the repository's files, so git leaves them alone without a change to .gitignore.
  if (!existsSync(join(store, '.gitignore'))) writeFileSync(join(store, '.gitignore'), '*\n');
  const partial = `${dest}.partial`;
  rmSync(partial, { recursive: true, force: true });
  log(`downloading "${artifact}" from run ${runId}${pr ? ` of pull request ${pr.number}` : ''}`);
  run(['run', 'download', String(runId), '--repo', repo, '--name', artifact, '--dir', partial]);
  const meta: RunMeta = {
    repo,
    runId,
    runUrl: info.html_url,
    sha: info.head_sha,
    ...(info.head_branch ? { branch: info.head_branch } : {}),
    ...(pr ? { pr: pr.number, prUrl: pr.url, title: pr.title } : {}),
    created,
    downloaded: new Date().toISOString(),
  };
  writeFileSync(join(partial, RUN_META), `${JSON.stringify(meta, null, 2)}\n`);
  rmSync(dest, { recursive: true, force: true });
  renameSync(partial, dest);
  // Read the verdicts now, while the download is fresh, so the list page opens at once.
  verdictsOf(dest, readdirSync(dest).filter(f => f.endsWith('.json') && f !== RUN_META && f !== RUN_VERDICTS && RUN_ID.test(f)));
  return id;
};

const RUN_ID = /^[\w.-]+$/;

const readMeta = (dir: string): RunMeta | undefined => {
  const text = readText(join(dir, RUN_META));
  if (text === undefined) return;
  try {
    const meta = JSON.parse(text) as RunMeta;
    return meta && typeof meta === 'object' && typeof meta.runId === 'number' ? meta : undefined;
  } catch {
    return;
  }
};

const verdictOf = (path: string): Verdict | undefined => {
  try {
    const affected = (JSON.parse(readText(path) ?? '') as { affected?: { affected?: unknown; reasons?: unknown; ignored?: unknown } }).affected;
    if (!affected || typeof affected.affected !== 'boolean') return;
    return {
      affected: affected.affected,
      changes: Array.isArray(affected.reasons) ? affected.reasons.length : 0,
      ignored: Array.isArray(affected.ignored) ? affected.ignored.length : 0,
    };
  } catch {
    return;
  }
};

type VerdictCache = Record<string, { size: number; mtime: number; verdict: Verdict | null }>;

/** Reads the cache, parses only the files it lacks or that changed since, and writes it back when it grew. */
const verdictsOf = (dir: string, files: string[]): Record<string, Verdict> => {
  let cache: VerdictCache = {};
  try {
    const parsed = JSON.parse(readText(join(dir, RUN_VERDICTS)) ?? '{}') as unknown;
    if (parsed && typeof parsed === 'object') cache = parsed as VerdictCache;
  } catch {
    cache = {};
  }
  const out: Record<string, Verdict> = {};
  let dirty = false;
  for (const file of files) {
    let stat;
    try {
      stat = statSync(join(dir, file));
    } catch {
      continue;
    }
    let entry = cache[file];
    if (!entry || entry.size !== stat.size || entry.mtime !== stat.mtimeMs) {
      entry = { size: stat.size, mtime: stat.mtimeMs, verdict: verdictOf(join(dir, file)) ?? null };
      cache[file] = entry;
      dirty = true;
    }
    if (entry.verdict) out[file] = entry.verdict;
  }
  if (dirty) {
    try {
      writeFileSync(join(dir, RUN_VERDICTS), `${JSON.stringify(cache)}\n`);
    } catch {
      // A read-only directory still gets its verdicts, read again next time.
    }
  }
  return out;
};

/**
 * Every run in `<root>/tmp/byakugan`: each directory with at least one explain file, newest first.
 * `verdicts` adds each app's verdict, for the list page; the first listing of a run reads its files.
 */
export const listRuns = (root: string, options: { verdicts?: boolean } = {}): SavedRun[] => {
  const store = join(root, RUNS_DIR);
  let names: string[];
  try {
    names = readdirSync(store);
  } catch {
    return [];
  }
  const runs: SavedRun[] = [];
  for (const id of names) {
    if (!RUN_ID.test(id) || id.endsWith('.partial')) continue;
    const dir = join(store, id);
    let stat;
    try {
      stat = statSync(dir);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    const files = readdirSync(dir)
      .filter(f => f.endsWith('.json') && f !== RUN_META && f !== RUN_VERDICTS && RUN_ID.test(f))
      .sort();
    if (!files.length) continue;
    const meta = readMeta(dir);
    const created = meta?.created ? Date.parse(meta.created) : NaN;
    const verdicts = options.verdicts ? verdictsOf(dir, files) : undefined;
    runs.push({ id, ...(meta ? { meta } : {}), files, ...(verdicts ? { verdicts } : {}), time: Number.isNaN(created) ? stat.mtimeMs : created });
  }
  return runs.sort((a, b) => b.time - a.time || a.id.localeCompare(b.id));
};

/** The path of one explain file of a saved run, or undefined when the run or the file is not in the list. */
export const runFile = (root: string, id: string, file: string): string | undefined => {
  const run = listRuns(root).find(r => r.id === id);
  return run?.files.includes(file) ? join(root, RUNS_DIR, id, file) : undefined;
};
