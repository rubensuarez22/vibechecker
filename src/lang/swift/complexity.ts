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

/**
 * Cuenta puntos de decisión en el cuerpo; las funciones anidadas se miden aparte.
 * Recorrido iterativo en preorden (pila explícita): no desborda con anidamientos profundos.
 */
function countBranches(body: SyntaxNode, nested: SyntaxNode[]): number {
  let n = 0;
  const stack: SyntaxNode[] = [...body.namedChildren].reverse();
  while (stack.length > 0) {
    const c = stack.pop()!;
    if (isFunction(c)) { nested.push(c); continue; }
    if (BRANCH_NODES.has(c.type)) n++;
    else if (c.type === 'switch_entry' && !c.namedChildren.some((k) => k.type === 'default_keyword')) n++;
    const kids = c.namedChildren;
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!);
  }
  return n;
}

/** Tamaño y complejidad ciclomática por función e inicializador (con cuerpo). */
export function functionStats(tree: Parser.Tree): FunctionStats[] {
  const out: FunctionStats[] = [];

  // Cada función, y después sus anidadas en orden (preorden), sin recursión.
  const measure = (root: SyntaxNode, rootQualified: string): void => {
    const work: { fn: SyntaxNode; qualified: string }[] = [{ fn: root, qualified: rootQualified }];
    while (work.length > 0) {
      const { fn, qualified } = work.pop()!;
      const body = fn.childForFieldName('body');
      if (!body) continue;
      const nested: SyntaxNode[] = [];
      const complexity = 1 + countBranches(body, nested);
      out.push({ qualified, lines: fn.endPosition.row - fn.startPosition.row + 1, complexity });
      for (let i = nested.length - 1; i >= 0; i--) work.push({ fn: nested[i]!, qualified: `${qualified}.${signatureOf(nested[i]!)}` });
    }
  };

  for (const { decl, node } of declEntries(tree.rootNode)) {
    if (decl.kind === 'function') measure(node, decl.qualified);
  }
  return out;
}
