import type Parser from 'web-tree-sitter';
import type { FunctionStats } from '../analyzer.js';
import { declEntries, signatureOf } from './declarations.js';

type SyntaxNode = Parser.SyntaxNode;

const BRANCH_NODES = new Set([
  'if_statement', 'guard_statement', 'for_statement', 'while_statement', 'repeat_while_statement',
  'catch_block', 'conjunction_expression', 'disjunction_expression', 'nil_coalescing_expression',
  'ternary_expression',
]);

const isFunction = (n: SyntaxNode): boolean => n.type === 'function_declaration' || n.type === 'init_declaration';

/** Cuenta puntos de decisión en el cuerpo; las funciones anidadas se miden aparte. */
function countBranches(node: SyntaxNode, nested: SyntaxNode[]): number {
  let n = 0;
  for (const c of node.namedChildren) {
    if (isFunction(c)) { nested.push(c); continue; }
    if (BRANCH_NODES.has(c.type)) n++;
    else if (c.type === 'switch_entry' && !c.namedChildren.some((k) => k.type === 'default_keyword')) n++;
    n += countBranches(c, nested);
  }
  return n;
}

/** Tamaño y complejidad ciclomática por función e inicializador (con cuerpo). */
export function functionStats(tree: Parser.Tree): FunctionStats[] {
  const out: FunctionStats[] = [];

  const measure = (fn: SyntaxNode, qualified: string): void => {
    const body = fn.childForFieldName('body');
    if (!body) return;
    const nested: SyntaxNode[] = [];
    const complexity = 1 + countBranches(body, nested);
    out.push({ qualified, lines: fn.endPosition.row - fn.startPosition.row + 1, complexity });
    for (const f of nested) measure(f, `${qualified}.${signatureOf(f)}`);
  };

  for (const { decl, node } of declEntries(tree.rootNode)) {
    if (decl.kind === 'function') measure(node, decl.qualified);
  }
  return out;
}
