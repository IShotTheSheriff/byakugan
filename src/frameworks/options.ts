import { visitorKeys } from 'oxc-parser';
import { parseSource } from '../parse.ts';

type Node = { type: string; [key: string]: unknown };

const childrenOf = (node: Node): Node[] => (visitorKeys[node.type] ?? []).flatMap(key => node[key] ?? []).filter((n): n is Node => typeof (n as Node)?.type === 'string');

const text = (node: Node | undefined): string | undefined => {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type !== 'TemplateLiteral' || (node.expressions as Node[]).length > 0) return;
  return (node.quasis as Array<{ value: { cooked: string | null } }>)[0].value.cooked ?? undefined;
};

const keyOf = (node: Node): string | undefined => {
  const key = node.key as Node | undefined;
  return key?.type === 'Identifier' && !node.computed ? (key.name as string) : text(key);
};

/** `resolve(__dirname, 'src', 'main')` and `path.join('src', 'main')` name one path, not two. */
const joinsPath = (node: Node): boolean => {
  const callee = node.callee as Node;
  const name = callee.type === 'MemberExpression' ? (callee.property as Node).name : callee.name;
  return name === 'resolve' || name === 'join';
};

/** The strings an option's value holds, in lists, object values, calls and variables of the same file. */
const stringsIn = (value: Node, variables: Map<string, Node>): string[] => {
  const out: string[] = [];
  const seen = new Set<Node>();
  const stack = [value];
  while (stack.length > 0) {
    const node = stack.pop() as Node;
    if (seen.has(node)) continue;
    seen.add(node);
    const own = text(node);
    if (own !== undefined) out.push(own);
    else if (node.type === 'Property') stack.push(node.value as Node);
    else if (node.type === 'Identifier') {
      const variable = variables.get(node.name as string);
      if (variable) stack.push(variable);
    } else if (node.type === 'CallExpression' && joinsPath(node)) {
      const args = node.arguments as Node[];
      const parts = args.map(text).filter(p => p !== undefined);
      if (parts.length > 0) out.push(parts.join('/'));
      stack.push(...args.filter(a => text(a) === undefined));
    } else stack.push(...childrenOf(node));
  }
  return out;
};

/**
 * Strings under every option called `name` in a config file, at any depth. With `sibling`, only
 * in objects that also have that key. JSON configs work too. A file that does not parse gives none:
 * the tool cannot load it either.
 */
export const optionStrings = (file: string, source: string, name: string, sibling?: string): string[] => {
  const json = file.endsWith('.json');
  const program = parseSource(json ? `${file}.js` : file, json ? `(${source}\n)` : source).program as unknown as Node;
  const variables = new Map<string, Node>();
  const values: Node[] = [];
  const stack = [program];
  while (stack.length > 0) {
    const node = stack.pop() as Node;
    if (node.type === 'VariableDeclarator' && node.init) variables.set((node.id as Node).name as string, node.init as Node);
    if (node.type === 'ObjectExpression') {
      const properties = (node.properties as Node[]).filter(p => p.type === 'Property');
      if (!sibling || properties.some(p => keyOf(p) === sibling)) values.push(...properties.filter(p => keyOf(p) === name).map(p => p.value as Node));
    }
    stack.push(...childrenOf(node));
  }
  return values.flatMap(value => stringsIn(value, variables));
};
