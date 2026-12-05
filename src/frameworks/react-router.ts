import { CODE, CONFIG_EXT, type FrameworkDefinition } from './types.ts';
import { VITE_PACKAGES } from './vite.ts';

/** React Router v7 framework mode and Remix: the plugin loads root, entries and routes by convention. */
export const reactRouter: FrameworkDefinition = {
  name: 'react-router',
  detect: { deps: ['@react-router/dev', '@remix-run/dev'], configs: ['react-router', 'remix'] },
  optionsFrom: ['vite', 'react-router'],
  setup: ({ deps, optionsText }) => {
    const app = /\bappDirectory\s*:\s*['"`]([^'"`]+)['"`]/.exec(optionsText)?.[1]?.replace(/^\.\//, '').replace(/\/$/, '') ?? 'app';
    return {
      entryPatterns: [
        `${app}/root.${CODE}`,
        `${app}/entry.{client,server}.${CODE}`,
        `${app}/routes.${CODE}`,
        `${app}/routes/**/*.{js,jsx,ts,tsx,md,mdx}`,
        `{vite,react-router}.config.${CONFIG_EXT}`,
        'remix.config.{js,mjs,cjs}',
      ],
      inputPatterns: ['public/**'],
      packages: [...VITE_PACKAGES, ...Object.keys(deps).filter(d => /^(@vitejs\/|@react-router\/|@remix-run\/|react-router$)/.test(d))],
    };
  },
  env: ['VITE_*'],
  inlinesCssImports: true,
};
