import { join, resolve } from 'node:path';
import { CONFIG_EXT, moduleAt, type FrameworkDefinition } from './types.ts';

export const VITE_PACKAGES = ['vite', 'react', 'react-dom', 'typescript', 'tailwindcss', '@tailwindcss/vite', 'postcss', 'autoprefixer', 'sass'];

export const vite: FrameworkDefinition = {
  name: 'vite',
  detect: { deps: ['vite'], configs: ['vite'] },
  optionsFrom: ['vite', 'react-router'],
  setup: ({ dir, deps, htmlReferences }) => ({
    entries: htmlReferences(join(dir, 'index.html')),
    entryPatterns: [`vite.config.${CONFIG_EXT}`],
    inputPatterns: ['index.html', 'public/**'],
    packages: [...VITE_PACKAGES, ...Object.keys(deps).filter(d => d.startsWith('@vitejs/'))],
  }),
  env: ['VITE_*'],
  inlinesCssImports: true,
};

export const VITE_CONFIG = /(^|[\\/])vite\.config\.[cm]?[jt]s$/;

/** `build: { ssr: 'src/entry-server' }` in a vite.config: the SSR entry, relative to the root, extension optional. */
export const modulesNamedInViteConfig = (text: string, dir: string, named: string[]): string[] => {
  const out: string[] = [];
  for (const match of text.matchAll(/\bssr\s*:\s*['"`]([^'"`\s*?:<>|{}$]+)['"`]/g)) {
    const found = moduleAt(resolve(dir, match[1].replace(/^\//, '')), dir, named);
    if (found) out.push(found);
  }
  return out;
};
