import { both, CODE, type FrameworkDefinition } from './types.ts';

/** No framework: package.json names the entries, or a file called index, main, server or app is one. */
export const none: FrameworkDefinition = {
  name: 'none',
  setup: ({ config, manifestEntries }) =>
    config.entry?.length
      ? { entryPatterns: [], inputPatterns: [], packages: [] }
      : { entries: manifestEntries(), entryPatterns: both(`{index,main,server,app}.${CODE}`), inputPatterns: [], packages: [] },
};
