import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { readJson, readText } from '../fs.ts';
import { optionStrings } from './options.ts';
import { both, CODE, CONFIG_EXT, isBuildOutput, moduleAt } from './types.ts';

// Tools that are not frameworks but load files by convention: hosting platforms, Cloudflare
// Workers and framework plugins. They apply whatever the framework.

/**
 * Entry points hosting platforms pick up from the file layout. Vercel runs a root `middleware`
 * in any framework and needs no config file for it. `proxy` is the newer name.
 */
export const PLATFORM_ENTRIES = [`api/**/*.${CODE}`, `{middleware,proxy}.${CODE}`, `vercel.${CONFIG_EXT}`, `netlify/{functions,edge-functions}/**/*.${CODE}`, `netlify/server/index.${CODE}`];

/** Files plugins load by convention, without an import from app code, when the app depends on the package. */
export const PLUGIN_ENTRIES: Record<string, string[]> = {
  'next-intl': [...both(`i18n/request.${CODE}`), ...both(`i18n.${CODE}`)],
  '@sentry/nextjs': [`sentry.{client,server,edge}.config.${CODE}`],
  // HonoX: the Vite plugin loads app/server.ts and app/client.ts, createApp() globs the routes.
  honox: [`app/{server,client}.${CODE}`, 'app/routes/**/*.{ts,tsx,js,jsx,md,mdx}', `app/islands/**/*.${CODE}`, 'app/**/$*.{ts,tsx,js,jsx}'],
};

/** Cloudflare Pages Functions: routes from the file layout under `functions/`, `_middleware` files included. */
export const PAGES_FUNCTIONS = [`functions/**/*.${CODE}`];

/**
 * Cloudflare Workers: `main` is the entry, `assets.directory` (or `site.bucket`) ships as is.
 * A Pages project (`pages_build_output_dir`, or a config without `main`) also runs `functions/`,
 * returned in `patterns`, and ships its output directory as is.
 */
export const wrangler = (dir: string): { entries: string[]; inputs: string[]; named: string[]; patterns: string[]; found: boolean } => {
  const out = { entries: [] as string[], inputs: [] as string[], named: [] as string[], patterns: [] as string[], found: false };
  let pages = false;
  for (const name of ['wrangler.jsonc', 'wrangler.json', 'wrangler.toml']) {
    const file = join(dir, name);
    if (!existsSync(file)) continue;
    out.found = true;
    const text = readText(file) ?? '';
    const values: string[][] = [[], []];
    if (name.endsWith('.toml')) {
      for (const m of text.matchAll(/^[ \t]*main[ \t]*=[ \t]*["']([^"']+)["']/gm)) values[0].push(m[1]);
      for (const m of text.matchAll(/^[ \t]*(?:directory|bucket|pages_build_output_dir)[ \t]*=[ \t]*["']([^"']+)["']/gm)) values[1].push(m[1]);
      if (/^[ \t]*pages_build_output_dir[ \t]*=/m.test(text)) pages = true;
    } else {
      const visit = (config: Record<string, unknown> | undefined) => {
        if (typeof config?.main === 'string') values[0].push(config.main);
        const assets = config?.assets as Record<string, unknown> | undefined;
        const site = config?.site as Record<string, unknown> | undefined;
        for (const d of [assets?.directory, site?.bucket, config?.pages_build_output_dir]) if (typeof d === 'string') values[1].push(d);
        if (config?.pages_build_output_dir !== undefined) pages = true;
        for (const env of Object.values((config?.env as Record<string, Record<string, unknown>>) ?? {})) visit(env);
      };
      visit(readJson(file));
    }
    if (values[0].length === 0) pages = true;
    for (const main of values[0]) {
      if (isBuildOutput(main)) continue;
      out.named.push(resolve(dir, main));
      if (existsSync(resolve(dir, main))) out.entries.push(resolve(dir, main));
    }
    for (const assets of values[1]) if (!isBuildOutput(assets)) out.inputs.push(`${assets.replace(/^\.\//, '').replace(/\/$/, '')}/**`);
  }
  if (pages) out.patterns.push(...PAGES_FUNCTIONS);
  return out;
};

/**
 * Files `vercel.json` or `vercel.ts` names, relative to the project: `proxy.entrypoint` and
 * `builds[].src` run, `includeFiles` globs ship with a function as they are.
 */
export const vercel = (dir: string): { entries: string[]; named: string[]; patterns: string[]; inputs: string[] } => {
  const out = { entries: [] as string[], named: [] as string[], patterns: [] as string[], inputs: [] as string[] };
  // A leading `!` would exclude files from every other pattern.
  const globs = (values: string[]) => values.map(v => v.replace(/^\.?\//, '')).filter(v => v !== '' && !v.startsWith('!'));
  for (const name of ['json', 'js', 'mjs', 'cjs', 'ts', 'mts', 'cts'].map(ext => `vercel.${ext}`)) {
    const file = join(dir, name);
    const text = readText(file);
    if (text === undefined) continue;
    for (const path of optionStrings(file, text, 'entrypoint')) {
      // `app.proxy:proxy` is a Python module.
      if (path.includes(':')) continue;
      const found = moduleAt(resolve(dir, path.replace(/^\//, '')), dir, out.named);
      if (found) out.entries.push(found);
    }
    // `package.json` stands for a framework build, and is an input already.
    out.patterns.push(...globs(optionStrings(file, text, 'src', 'use')).filter(src => basename(src) !== 'package.json'));
    out.inputs.push(...globs(optionStrings(file, text, 'includeFiles')));
  }
  return out;
};

/**
 * Netlify function directories `netlify.toml` names: `[functions] directory`, the older
 * `[build] functions` and `[build] edge_functions`, relative to `[build] base` when set.
 * Netlify bundles `<dir>/<name>.js`, `<dir>/<name>/index.js` and `<dir>/<name>/<name>.js`,
 * nothing else in the directory. The default directories are in `PLATFORM_ENTRIES`.
 * `glob` lists files under `dir` that match the patterns.
 */
export const netlify = (dir: string, glob: (patterns: string[]) => string[]): { entries: string[]; patterns: string[]; deleted: string[] } => {
  const out = { entries: [] as string[], patterns: [] as string[], deleted: [] as string[] };
  const text = readText(join(dir, 'netlify.toml'));
  if (text === undefined) return out;
  const values: Record<string, string> = {};
  let table = '';
  for (const line of text.split('\n')) {
    const header = /^\s*\[\s*([\w."-]+)\s*\]/.exec(line);
    if (header) table = header[1];
    const pair = /^\s*([\w-]+)\s*=\s*(["'])([^"'\n]*)\2/.exec(line);
    if (pair && (table === 'build' || table === 'functions')) values[`${table}.${pair[1]}`] ??= pair[3];
  }
  const clean = (path: string | undefined) => {
    const p = path?.trim().replace(/^\.\//, '').replace(/\/+$/, '');
    return p && !/[*?{}[\]!]/.test(p) && !p.split('/').includes('..') && !p.startsWith('/') ? p : undefined;
  };
  const base = clean(values['build.base']);
  for (const value of [values['functions.directory'], values['build.functions'], values['build.edge_functions']]) {
    const fns = clean(value);
    if (!fns) continue;
    // A path relative to the base, or to this directory when netlify.toml already sits in the base.
    for (const d of new Set([fns, ...(base ? [`${base}/${fns}`] : [])])) {
      out.patterns.push(`${d}/*.${CODE}`, `${d}/*/index.${CODE}`);
      // A glob cannot say `<name>/<name>.js`, so the entries come from a filter, and git mode
      // counts the deletion of any file one level down: the file is gone, nothing is left to filter.
      out.deleted.push(`${d}/*/*.${CODE}`);
      for (const file of glob([`${d}/*/*.${CODE}`])) {
        if (basename(file).replace(/\.[^.]+$/, '') === basename(dirname(file))) out.entries.push(file);
      }
    }
  }
  return out;
};
