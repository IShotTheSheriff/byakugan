import { relative } from 'node:path';
import { isFile } from '../fs.ts';
import type { Config } from '../project.ts';

export type Framework = 'next' | 'vite' | 'react-router' | 'nuxt' | 'sveltekit' | 'astro' | 'react-native' | 'none';

export const CODE = '{js,jsx,ts,tsx,mjs,cjs,mts,cts}';
export const CONFIG_EXT = '{js,mjs,cjs,ts,mts,cts}';
/** Code a component framework compiles: its own files plus scripts. */
export const COMPONENT_CODE = '{vue,svelte,astro,js,jsx,ts,tsx,mjs,cjs,mts,cts}';

export const both = (pattern: string) => [pattern, `src/${pattern}`];

export const isBuildOutput = (path: string) => /(^|\/)(dist|build|out|\.output|\.wrangler)(\/|$)/.test(path.replace(/^\.\//, ''));

const MODULE_SUFFIXES = ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx'];

/**
 * The module a config names by absolute path `base`, extension optional, as Next.js, Vite and
 * Nitro load them. Every candidate goes into `named`, so git mode still matches the file after a
 * pull request deletes it. Returns the file found.
 */
export const moduleAt = (base: string, dir: string, named: string[]): string | undefined => {
  if (base.includes('/node_modules/') || isBuildOutput(relative(dir, base))) return;
  const candidates = /\.[cm]?[jt]sx?$/.test(base) ? [base] : [base, `${base}/index`].flatMap(b => MODULE_SUFFIXES.map(e => b + e));
  named.push(...candidates);
  return candidates.find(isFile);
};

/** Strings in an array option, e.g. `pageExtensions: ['page.tsx', 'page.ts']`. */
export const arrayOption = (text: string, name: string): string[] => {
  const out: string[] = [];
  for (const match of text.matchAll(new RegExp(`\\b${name}\\s*:\\s*\\[([^\\]]{0,2000})\\]`, 'g'))) {
    for (const s of match[1].matchAll(/['"`]([^'"`\n]+)['"`]/g)) out.push(s[1]);
  }
  return out;
};

/** What `loadProject` hands a framework to find its entries. */
export interface SetupContext {
  /** The app directory, absolute. */
  dir: string;
  /** Dependencies declared by the app and the workspace above it, the closest declaration winning. */
  deps: Record<string, unknown>;
  config: Config;
  /** Text of the config files in `optionsFrom`, joined. Empty without them. */
  optionsText: string;
  /** Files an HTML file loads with `<script src>`, `<link href>` and other `src` attributes. */
  htmlReferences(html: string): string[];
  /** Files `package.json` names (`main`, `exports`, `bin`, …) plus `index`, `main`, `server` or `app` files. */
  manifestEntries(): string[];
}

/** Entries, inputs and packages a framework adds. Patterns are globs relative to the app directory. */
export interface Setup {
  /** Entry files found without a glob, absolute. */
  entries?: string[];
  entryPatterns: string[];
  inputPatterns: string[];
  /** Packages tracked by installed version, when the app depends on them. */
  packages: string[];
}

/** What byakugan knows about one framework. Every field but `name` and `setup` is optional. */
export interface FrameworkDefinition {
  name: Framework;
  /** Detected when the app's own package.json depends on one of `deps`, or a `<name>.config.*` file of `configs` sits in the app directory. */
  detect?: { deps: string[]; configs: string[] };
  /** Config files (`<name>.config.*`) whose text `optionsText` holds: `pageExtensions`, `appDirectory`, Sass options. */
  optionsFrom?: string[];
  setup(context: SetupContext): Setup;
  /** Directories the framework generates on install or build. Merged into `generated`. */
  generated?: string[];
  /** Modules the framework provides at build time, which no file backs. Merged into `virtual`. */
  virtual?: string[];
  /** Aliases the framework defines in a tsconfig it generates, for runs before that file exists. */
  aliases?(dir: string): Record<string, string[]>;
  /** Environment variables the framework inlines by name (globs). */
  env?: string[];
  /** Modules whose named imports are environment variables the framework inlines, such as SvelteKit's `$env/static/public`. */
  envModules?: RegExp;
  /** Extra resolver condition sets: `react-server`, and edge runtimes such as `edge-light`. */
  reactServer?: boolean;
  edge?: Array<'edge-light'>;
  /** Platforms whose file variants (`Button.ios.tsx`) all count. */
  platforms?: string[];
  /** Packages the framework aliases to its own copies, so installing them is optional. */
  provides?: RegExp;
  /** Strict mode: a `'use client'` module a server module imports ships whole. */
  clientReferences?: boolean;
  /** The bundler runs postcss-import before the project's PostCSS plugins, so Tailwind sees `@import`s inlined. */
  inlinesCssImports?: boolean;
}
