import { join } from 'node:path';
import { CONFIG_EXT, type FrameworkDefinition } from './types.ts';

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
