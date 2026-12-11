import type Parser from 'web-tree-sitter';
import type { RawDecl } from '../analyzer.js';
import type { SymbolKind } from '../../model/graph.js';

type SyntaxNode = Parser.SyntaxNode;

/** Una declaración junto con su nodo sintáctico (la reutiliza complexity.ts). */
export interface DeclEntry { decl: RawDecl; node: SyntaxNode }

const WRAPPER_TYPES = new Set(['optional_type', 'array_type', 'opaque_type', 'existential_type', 'parenthesized_type']);

/**
 * Nombre simple de un tipo anotado: quita `any`/`some`/`?`/`!`/`[T]` y genéricos.
 * `Foo.Bar<X>` -> `Bar`. Devuelve undefined para tuplas, funciones o diccionarios.
 */
export function typeNameOf(node: SyntaxNode | null | undefined): string | undefined {
  let n = node;
  while (n && (n.type === 'type_annotation' || WRAPPER_TYPES.has(n.type))) {
    n = n.type === 'type_annotation'
      ? n.namedChildren.find((c) => c.type !== 'comment')
      : n.namedChildren.find((c) => c.type !== 'comment' && c.type !== 'modifiers');
  }
  if (!n) return undefined;
  if (n.type === 'type_identifier') return n.text;
  if (n.type === 'user_type') {
    const ids = n.namedChildren.filter((c) => c.type === 'type_identifier');
    return ids.length ? ids[ids.length - 1]!.text : undefined;
  }
  return undefined;
}

/** Nombre completo con puntos de un user_type (sin genéricos): `Outer.Inner`. */
function dottedTypeName(node: SyntaxNode): string {
  if (node.type !== 'user_type') return node.text;
  return node.namedChildren.filter((c) => c.type === 'type_identifier').map((c) => c.text).join('.');
}

function paramLabel(param: SyntaxNode): string {
  const ext = param.childForFieldName('external_name');
  if (ext) return ext.text;
  const name = param.namedChildren.find((c) => c.type === 'simple_identifier');
  return name ? name.text : '_';
}

/** `execute(items:)`, `submit(_:)`, `init(useCase:)`, `load()`. */
export function signatureOf(fn: SyntaxNode): string {
  const base = fn.type === 'init_declaration' ? 'init' : (fn.childForFieldName('name')?.text ?? '');
  const labels = fn.namedChildren.filter((c) => c.type === 'parameter').map((p) => `${paramLabel(p)}:`);
  return `${base}(${labels.join('')})`;
}

function inheritsOf(node: SyntaxNode): string[] {
  const out: string[] = [];
  for (const c of node.namedChildren) {
    if (c.type !== 'inheritance_specifier') continue;
    // nombre completo con puntos (`Foundation.X`): resolve no lo confunde con un `X` del proyecto
    const from = c.childForFieldName('inherits_from');
    const t = from?.type === 'user_type' ? dottedTypeName(from) : typeNameOf(from);
    if (t) out.push(t);
  }
  return out;
}

const TYPE_KINDS: Record<string, SymbolKind> = {
  struct: 'struct', class: 'class', enum: 'enum', actor: 'actor', extension: 'extension',
};

const MEMBER_CONTAINERS = new Set(['class_body', 'enum_class_body', 'protocol_body', 'ERROR']);

function propertyNames(pattern: SyntaxNode): string[] {
  const out: string[] = [];
  const stack = [pattern];
  while (stack.length > 0) {
    const p = stack.pop()!;
    if (p.type === 'simple_identifier') { out.push(p.text); continue; }
    const bound = p.childForFieldName('bound_identifier');
    if (bound) { out.push(bound.text); continue; }
    const kids = p.namedChildren.filter((c) => c.type === 'pattern' || c.type === 'simple_identifier');
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!);
  }
  return out;
}

/** Recorre el árbol y devuelve declaraciones con su nodo, en orden de aparición. */
export function declEntries(root: SyntaxNode): DeclEntry[] {
  const out: DeclEntry[] = [];

  const mk = (
    node: SyntaxNode, nameNode: SyntaxNode, parent: string | null, name: string, symbolKind: SymbolKind,
    kind: RawDecl['kind'], qualified: string, extra: Partial<RawDecl> = {},
  ): RawDecl => {
    const decl: RawDecl = {
      qualified, name, symbolKind, kind,
      range: { startLine: node.startPosition.row + 1, endLine: node.endPosition.row + 1 },
      nameLine: nameNode.startPosition.row + 1,
      parentQualified: parent,
      inherits: [],
      ...extra,
    };
    out.push({ decl, node });
    return decl;
  };

  // Recorrido iterativo en preorden (pila explícita): no desborda con anidamientos profundos.
  const stack: { node: SyntaxNode; parent: string | null }[] = [];
  const visitMembers = (container: SyntaxNode, parentQualified: string | null): void => {
    const kids = container.namedChildren;
    for (let i = kids.length - 1; i >= 0; i--) stack.push({ node: kids[i]!, parent: parentQualified });
  };

  const visit = (node: SyntaxNode, parent: string | null): void => {
    const join = (n: string): string => (parent ? `${parent}.${n}` : n);
    switch (node.type) {
      case 'class_declaration':
      case 'protocol_declaration': {
        const nameNode = node.childForFieldName('name');
        if (!nameNode) return;
        const dk = node.childForFieldName('declaration_kind')?.text ?? 'class';
        const isExt = dk === 'extension';
        const symbolKind: SymbolKind = node.type === 'protocol_declaration' ? 'protocol' : (TYPE_KINDS[dk] ?? 'class');
        // Una extensión se identifica por el tipo extendido; su nombre completo no depende del contenedor.
        const name = isExt ? dottedTypeName(nameNode) : nameNode.text;
        const qualified = isExt ? name : join(name);
        mk(node, nameNode, isExt ? null : parent, isExt ? name.split('.').pop()! : name, symbolKind, 'type', qualified, {
          inherits: inheritsOf(node),
        });
        const body = node.childForFieldName('body');
        if (body) visitMembers(body, qualified);
        return;
      }
      case 'function_declaration':
      case 'protocol_function_declaration':
      case 'init_declaration': {
        const nameNode = node.childForFieldName('name');
        if (!nameNode) return;
        const sig = signatureOf(node);
        mk(node, nameNode, parent, sig, node.type === 'init_declaration' ? 'initializer' : 'function', 'function', join(sig));
        return;
      }
      case 'property_declaration':
      case 'protocol_property_declaration': {
        interface Group { names: { node: SyntaxNode; name: string }[]; type?: string; closed: boolean }
        let group: Group | undefined;
        const groups: Group[] = [];
        for (const c of node.children) {
          if (c.type === 'pattern') {
            if (!group || group.closed) { group = { names: [], closed: false }; groups.push(group); }
            for (const n of propertyNames(c)) group.names.push({ node: c, name: n });
          } else if (c.type === 'type_annotation' && group) {
            group.type = typeNameOf(c);
            group.closed = true;
          } else if (group && (c.type === 'computed_property' || c.type === '=')) {
            group.closed = true;
          }
        }
        for (const g of groups) {
          for (const n of g.names) {
            const nameNode = n.node.childForFieldName('bound_identifier') ?? n.node;
            mk(node, nameNode, parent, n.name, 'property', 'property', join(n.name), g.type ? { declaredType: g.type } : {});
          }
        }
        return;
      }
      default:
        if (MEMBER_CONTAINERS.has(node.type) && parent !== null) visitMembers(node, parent);
        else if (node.type === 'ERROR' && parent === null) visitMembers(node, null);
    }
  };

  visitMembers(root, null);
  while (stack.length > 0) {
    const { node, parent } = stack.pop()!;
    visit(node, parent);
  }
  return out;
}

export function extractDecls(tree: Parser.Tree, _source: string): RawDecl[] {
  return declEntries(tree.rootNode).map((e) => e.decl);
}
