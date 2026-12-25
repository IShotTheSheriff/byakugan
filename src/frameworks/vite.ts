import { join, resolve } from 'node:path';
import { optionStrings } from './options.ts';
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

/**
 * Entries a vite.config names, relative to the root, extension optional: `build.ssr`,
 * `rollupOptions.input`, `rolldownOptions.input` and `lib.entry`, also under `environments`.
 */
export const modulesNamedInViteConfig = (file: string, text: string, dir: string, named: string[]): string[] => {
  const out: string[] = [];
  const ssr = [...text.matchAll(/\bssr\s*:\s*['"`]([^'"`\n]+)['"`]/g)].map(m => m[1]);
  for (const path of [...ssr, ...optionStrings(file, text, 'input'), ...optionStrings(file, text, 'entry')]) {
    if (/[\s*?:<>|{}$]/.test(path)) continue;
    const found = moduleAt(resolve(dir, path.replace(/^\//, '')), dir, named);
    if (found) out.push(found);
  }
  return out;
};
