import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { parseSync } from 'oxc-parser';
import { loadProject } from '../src/index.ts';
import { FRAMEWORKS, MODES } from '../src/project.ts';
import { app } from './helpers.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const schema = JSON.parse(read('byakugan.schema.json'));

/** Field names of `interface Config` in src/project.ts, the shape `loadProject` reads. */
const configFields = (): string[] => {
  const { program } = parseSync('project.ts', read('src/project.ts'));
  for (const statement of program.body) {
    const node = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
    if (node?.type !== 'TSInterfaceDeclaration' || node.id.name !== 'Config') continue;
    return node.body.body.map(member => {
      assert.ok(member.type === 'TSPropertySignature' && member.key.type === 'Identifier', 'Config holds only plain fields');
      return member.key.name;
    });
  }
  throw new Error('src/project.ts has no interface Config');
};

describe('byakugan.schema.json', () => {
  test('lists every field of Config, and nothing else', () => {
    const fields = Object.keys(schema.properties).filter(f => f !== '$schema');
    assert.deepEqual(fields.sort(), configFields().sort());
  });

  test('framework and mode accept what byakugan accepts', () => {
    assert.deepEqual(schema.properties.framework.enum, FRAMEWORKS);
    assert.deepEqual(schema.properties.mode.enum, MODES);
  });

  test('docs/configuration.md describes every field and links the schema', () => {
    const docs = read('docs/configuration.md');
    for (const field of configFields()) assert.match(docs, new RegExp(`^\\| \`${field}\` +\\|`, 'm'), `no row for "${field}"`);
    assert.ok(docs.includes(`"$schema": "${schema.$id}"`));
  });

  test('ships in the npm package', () => {
    assert.ok(JSON.parse(read('package.json')).files.includes('byakugan.schema.json'));
  });
});

describe('modularizeImports in byakugan.json', () => {
  const load = (config: string) => loadProject({ cwd: app({ 'package.json': { name: 'icons-app' }, 'byakugan.json': config, 'src/index.ts': '' }) });

  test('a rule with a transform string loads', () => {
    const project = load('{ "$schema": "x", "modularizeImports": { "icons": { "transform": "icons/{{ kebabCase member }}" } } }');
    assert.equal(project.config.modularizeImports?.icons.transform, 'icons/{{ kebabCase member }}');
  });

  for (const config of [
    '{ "modularizeImports": { "icons": "icons/{{member}}" } }',
    '{ "modularizeImports": { "icons": { "transform": { "Home": "icons/home" } } } }',
    '{ "modularizeImports": { "icons": null } }',
  ]) {
    test(`${config} throws`, () => {
      assert.throws(() => load(config), /"modularizeImports" rule for "icons" must be an object with a "transform" string/);
    });
  }
});
