import { dirname, relative, resolve } from 'node:path';
import { isFile } from '../fs.ts';
import { arrayOption, both, CODE, CONFIG_EXT, isBuildOutput, type FrameworkDefinition } from './types.ts';

const ROUTE_EXTENSIONS = ['js', 'jsx', 'ts', 'tsx', 'mjs', 'md', 'mdx'];

const APP_FILES = [
  'page',
  'layout',
  'template',
  'loading',
  'error',
  'global-error',
  'global-not-found',
  'not-found',
  'forbidden',
  'unauthorized',
  'default',
  'route',
  'icon',
  'apple-icon',
  'opengraph-image',
  'twitter-image',
  'sitemap',
  'robots',
  'manifest',
].join(',');

const STATIC_METADATA =
  '{favicon.ico,icon*.{ico,jpg,jpeg,png,svg},apple-icon*.{jpg,jpeg,png},opengraph-image*.{jpg,jpeg,png,gif},twitter-image*.{jpg,jpeg,png,gif},*.alt.txt,robots.txt,sitemap.xml,manifest.{json,webmanifest}}';

const PACKAGES = [
  'next',
  'react',
  'react-dom',
  'typescript',
  'tailwindcss',
  '@tailwindcss/postcss',
  '@tailwindcss/turbopack',
  'postcss',
  'autoprefixer',
  'sass',
  'babel-plugin-react-compiler',
  '@next/mdx',
];

export const next: FrameworkDefinition = {
  name: 'next',
  detect: { deps: ['next'], configs: ['next'] },
  optionsFrom: ['next'],
  setup: ({ optionsText }) => {
    const custom = arrayOption(optionsText, 'pageExtensions').map(e => e.replace(/^\./, ''));
    const routeExt = `{${[...new Set([...ROUTE_EXTENSIONS, ...custom])].join(',')}}`;
    return {
      entryPatterns: [
        ...both(`app/**/{${APP_FILES}}.${routeExt}`),
        ...both(`pages/**/*.${routeExt}`),
        ...both(`{middleware,proxy,instrumentation,instrumentation-client}.${CODE}`),
        ...both(`mdx-components.${CODE}`),
        `next.config.${CONFIG_EXT}`,
      ],
      inputPatterns: ['public/**', ...both(`app/**/${STATIC_METADATA}`)],
      packages: PACKAGES,
    };
  },
  env: ['NEXT_PUBLIC_*'],
  reactServer: true,
  edge: ['edge-light'],
  provides: /^(server-only|client-only|styled-jsx)(\/|$)/,
  clientReferences: true,
};

export const NEXT_CONFIG = /(^|[\\/])next\.config\.[cm]?[jt]s$/;
const MODULE_SUFFIXES = ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx'];

/**
 * `cacheHandlers: { remote: require.resolve('./remote-handler') }` in `file`, a next.config:
 * Next.js loads a module by path, extension optional. Every candidate goes into `named`, so git
 * mode still matches the file after the pull request deletes it. Returns the files found.
 */
export const modulesNamedInNextConfig = (file: string, text: string, dir: string, named: string[]): string[] => {
  const out: string[] = [];
  for (const match of text.matchAll(/['"`](\.{1,2}\/[^'"`\s*?:<>|{}$]+)['"`]/g)) {
    const base = resolve(dirname(file), match[1]);
    if (/\.[A-Za-z0-9]{1,6}$/.test(base) || base.includes('/node_modules/') || isBuildOutput(relative(dir, base))) continue;
    const candidates = [base, `${base}/index`].flatMap(b => MODULE_SUFFIXES.map(e => b + e));
    named.push(...candidates);
    const found = candidates.find(isFile);
    if (found) out.push(found);
  }
  return out;
};
