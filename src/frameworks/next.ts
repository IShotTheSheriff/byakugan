import { dirname, resolve } from 'node:path';
import { arrayOption, both, CODE, CONFIG_EXT, moduleAt, type FrameworkDefinition } from './types.ts';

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
        // With `pageExtensions: ['page.ts']`, Next.js loads `proxy.page.ts`.
        ...[CODE, ...custom].flatMap(ext => both(`{middleware,proxy,instrumentation,instrumentation-client,mdx-components}.${ext}`)),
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

/**
 * `cacheHandlers: { remote: require.resolve('./remote-handler') }` in `file`, a next.config:
 * Next.js loads a module by path, extension optional. Returns the files found.
 */
export const modulesNamedInNextConfig = (file: string, text: string, dir: string, named: string[]): string[] => {
  const out: string[] = [];
  for (const match of text.matchAll(/['"`](\.{1,2}\/[^'"`\s*?:<>|{}$]+)['"`]/g)) {
    const base = resolve(dirname(file), match[1]);
    if (/\.[A-Za-z0-9]{1,6}$/.test(base)) continue;
    const found = moduleAt(base, dir, named);
    if (found) out.push(found);
  }
  return out;
};
