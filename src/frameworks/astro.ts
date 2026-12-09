import { CODE, CONFIG_EXT, type FrameworkDefinition } from './types.ts';

const PACKAGES = ['astro', 'vite', 'typescript', 'postcss', 'sass', 'tailwindcss'];

export const astro: FrameworkDefinition = {
  name: 'astro',
  detect: { deps: ['astro'], configs: ['astro'] },
  setup: ({ deps }) => ({
    entryPatterns: [
      `src/pages/**/*.{astro,md,mdx,html,js,ts}`,
      `src/middleware.${CODE}`,
      `src/middleware/index.${CODE}`,
      `src/content.config.${CODE}`,
      `src/live.config.${CODE}`,
      `src/content/config.${CODE}`,
      `astro.config.${CONFIG_EXT}`,
    ],
    inputPatterns: ['public/**', 'src/content/**'],
    packages: [...PACKAGES, ...Object.keys(deps).filter(d => d.startsWith('@astrojs/'))],
  }),
  generated: ['.astro/**'],
  virtual: ['astro:*', 'astro:*/**'],
  env: ['PUBLIC_*'],
};
