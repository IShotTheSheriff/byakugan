import { join } from 'node:path';
import { CODE, COMPONENT_CODE, CONFIG_EXT, type FrameworkDefinition } from './types.ts';

const PACKAGES = ['@sveltejs/kit', 'svelte', 'vite', '@sveltejs/vite-plugin-svelte', 'typescript', 'postcss', 'sass', 'tailwindcss'];

export const sveltekit: FrameworkDefinition = {
  name: 'sveltekit',
  detect: { deps: ['@sveltejs/kit'], configs: ['svelte'] },
  setup: ({ deps }) => ({
    entryPatterns: [
      `src/routes/**/*.${COMPONENT_CODE}`,
      `src/hooks.${CODE}`,
      `src/hooks.{server,client,universal}.${CODE}`,
      `src/params/**/*.${CODE}`,
      `src/service-worker.${CODE}`,
      `src/service-worker/index.${CODE}`,
      'svelte.config.{js,mjs,ts}',
      `vite.config.${CONFIG_EXT}`,
    ],
    inputPatterns: ['src/app.html', 'src/error.html', 'static/**'],
    packages: [...PACKAGES, ...Object.keys(deps).filter(d => d.startsWith('@sveltejs/adapter-'))],
  }),
  generated: ['.svelte-kit/**'],
  virtual: ['$app/**', '$env/**', '$service-worker'],
  aliases: dir => ({ $lib: [join(dir, 'src/lib')] }),
  env: ['PUBLIC_*'],
  // `import { PUBLIC_API } from '$env/static/public'` (and `/private`) is inlined at build time.
  envModules: /^\$env\/static\/(public|private)$/,
};
