import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CODE, COMPONENT_CODE, CONFIG_EXT, type FrameworkDefinition } from './types.ts';

const PACKAGES = ['nuxt', 'vue', 'vue-router', 'typescript', 'vite', 'postcss', 'sass', 'tailwindcss'];

export const nuxt: FrameworkDefinition = {
  name: 'nuxt',
  detect: { deps: ['nuxt'], configs: ['nuxt'] },
  setup: ({ dir, deps }) => {
    // Nuxt 4 keeps the app in `app/`. Components, composables and utils are auto-imported, so all of them count.
    const src = existsSync(join(dir, 'app')) && (existsSync(join(dir, 'app', 'app.vue')) || existsSync(join(dir, 'app', 'pages'))) ? 'app/' : '';
    return {
      entryPatterns: [
        `${src}{app,error}.vue`,
        `${src}app.config.${CODE}`,
        `${src}{pages,layouts,components,composables,utils,plugins,middleware}/**/*.${COMPONENT_CODE}`,
        `{server,shared,modules}/**/*.${CODE}`,
        `nuxt.config.${CONFIG_EXT}`,
      ],
      // @nuxt/content builds pages from the files in content/.
      inputPatterns: ['public/**', ...('@nuxt/content' in deps ? ['content/**'] : [])],
      packages: [...PACKAGES, ...Object.keys(deps).filter(d => d.startsWith('@nuxt/') || d.startsWith('@nuxtjs/'))],
    };
  },
  generated: ['.nuxt/**', '.output/**'],
  virtual: ['#*', '#*/**'],
  aliases: dir => {
    const src = existsSync(join(dir, 'app', 'app.vue')) || existsSync(join(dir, 'app', 'pages')) ? join(dir, 'app') : dir;
    return { '~': [src], '@': [src], '~~': [dir], '@@': [dir] };
  },
};
