import type Parser from 'web-tree-sitter';
import type { RawDecl, RawRef } from '../analyzer.js';
import { signatureOf, typeNameOf } from './declarations.js';

type SyntaxNode = Parser.SyntaxNode;

/** Etiqueta de una clausura final (`f { … }`): en la resolución casa con cualquier etiqueta. */
export const TRAILING_LABEL = '*';

/** Tipo conocido de un nombre (parámetro, local o propiedad); undefined = desconocido/inferido. */
type Bindings = Map<string, string | undefined>;

interface Scope {
  /** qualified del decl más interno (null = fuera de cualquier decl: se ignora). */
  from: string | null;
  /** qualified del tipo o extensión que encierra (para `self.x` y propiedades). */
  owner: string | null;
  /** parámetros y locales de la función en curso (plano, sin bloques). */
  locals: Bindings | null;
  /** nombres de parámetros genéricos visibles (no son tipos del proyecto). */
  generics: ReadonlySet<string>;
}

const PROPERTY_NODES = new Set(['property_declaration', 'protocol_property_declaration']);
const UNWRAP_TYPES = new Set(['type_annotation', 'optional_type', 'existential_type', 'opaque_type', 'parenthesized_type']);
const UNWRAP_EXPRS = new Set(['try_expression', 'await_expression', 'parenthesized_expression']);

const isUpper = (s: string): boolean => /^[A-Z]/.test(s);
const line = (n: SyntaxNode): number => n.startPosition.row + 1;

/**
 * Tipo de receptor de una anotación: `Foo`, `Foo?`, `any Foo` -> `Foo`; `[Foo]` -> `Array`;
 * `[K: V]` -> `Dictionary`; funciones/tuplas -> su texto (nunca es un tipo del proyecto).
 */
export function receiverTypeOf(node: SyntaxNode | null | undefined): string | undefined {
  if (!node) return undefined;
  if (UNWRAP_TYPES.has(node.type)) {
    return receiverTypeOf(node.namedChildren.find((c) => c.type !== 'comment' && c.type !== 'modifiers'));
  }
  if (node.type === 'array_type') return 'Array';
  if (node.type === 'dictionary_type') return 'Dictionary';
  if (node.type === 'user_type' || node.type === 'type_identifier') return typeNameOf(node);
  return node.text;
}

/** Tipo inferible de un valor inicial: `Foo(…)`, `Outer.Inner(…)`, `Gen<T>(…)`, con try/await. */
function inferredTypeOf(expr: SyntaxNode): string | undefined {
  let e: SyntaxNode | null | undefined = expr;
  while (e && UNWRAP_EXPRS.has(e.type)) e = e.childForFieldName('expr') ?? e.namedChildren[e.namedChildren.length - 1];
  if (!e) return undefined;
  if (e.type === 'constructor_expression') {
    const t = e.childForFieldName('constructed_type');
    return t?.type === 'user_type' ? typeNameOf(t) : undefined;
  }
  if (e.type !== 'call_expression') return undefined;
  const callee = e.namedChildren[0];
  if (callee?.type === 'simple_identifier') return isUpper(callee.text) ? callee.text : undefined;
  if (callee?.type === 'navigation_expression') {
    const m = callee.childForFieldName('suffix')?.childForFieldName('suffix');
    return m && isUpper(m.text) ? m.text : undefined;
  }
  return undefined;
}

function patternNames(pattern: SyntaxNode): string[] {
  const bound = pattern.childForFieldName('bound_identifier');
  if (bound) return [bound.text];
  return pattern.namedChildren.flatMap((c) => (c.type === 'pattern' ? patternNames(c) : c.type === 'simple_identifier' ? [c.text] : []));
}

/** Nombres que declara una property_declaration con su tipo (anotado o inferido de `T(…)`). */
function bindingsOf(prop: SyntaxNode): [string, string | undefined][] {
  const out: [string, string | undefined][] = [];
  let pending: string[] = [];
  const settle = (t: string | undefined): void => {
    for (const n of pending) out.push([n, t]);
    pending = [];
  };
  for (const c of prop.namedChildren) {
    if (c.type === 'pattern') pending.push(...patternNames(c));
    else if (c.type === 'type_annotation') settle(receiverTypeOf(c));
    else if (pending.length > 0 && c.type !== 'value_binding_pattern' && c.type !== 'modifiers') settle(inferredTypeOf(c));
  }
  settle(undefined);
  return out;
}

function labelsOf(callSuffix: SyntaxNode | undefined): string[] {
  const out: string[] = [];
  if (!callSuffix) return out;
  for (const c of callSuffix.namedChildren) {
    if (c.type === 'value_arguments') {
      for (const a of c.namedChildren) {
        if (a.type !== 'value_argument') continue;
        out.push(a.childForFieldName('name')?.text ?? '_');
      }
    } else if (c.type === 'lambda_literal' || c.type === 'annotated_lambda') {
      out.push(TRAILING_LABEL);
    }
  }
  return out;
}

function withGenerics(outer: ReadonlySet<string>, decl: SyntaxNode): ReadonlySet<string> {
  const params = decl.namedChildren.find((c) => c.type === 'type_parameters');
  if (!params) return outer;
  const names = new Set(outer);
  for (const p of params.namedChildren) {
    const id = p.type === 'type_parameter' ? p.namedChildren.find((c) => c.type === 'type_identifier') : undefined;
    if (id) names.add(id.text);
  }
  return names;
}

/**
 * Referencias crudas de un archivo. `decls` debe venir de `extractDecls` sobre el mismo árbol:
 * cada referencia se atribuye al decl más interno que la contiene sintácticamente
 * (propiedad, función, init o tipo). Lo que no está dentro de ningún decl se ignora.
 */
export function extractRefs(tree: Parser.Tree, decls: RawDecl[]): RawRef[] {
  const refs: RawRef[] = [];

  // Decls por (tipo, líneas, nombre) para reconocer su nodo sintáctico durante el recorrido.
  const pending = new Map<string, RawDecl[]>();
  const keyOf = (kind: string, n: SyntaxNode, name: string): string =>
    `${kind}:${n.startPosition.row + 1}:${n.endPosition.row + 1}:${name}`;
  for (const d of decls) {
    const k = `${d.kind}:${d.range.startLine}:${d.range.endLine}:${d.name}`;
    const list = pending.get(k);
    if (list) list.push(d); else pending.set(k, [d]);
  }
  const take = (kind: RawDecl['kind'], n: SyntaxNode, name: string): RawDecl | undefined =>
    pending.get(keyOf(kind, n, name))?.shift();

  // Propiedades por tipo: base desde los decls (incluye extensiones del archivo);
  // se refinan con la sintaxis del cuerpo (p. ej. `[Foo]` -> Array) al entrar al tipo.
  const members = new Map<string, Bindings>();
  const membersOf = (q: string): Bindings => {
    let m = members.get(q);
    if (!m) { m = new Map(); members.set(q, m); }
    return m;
  };
  for (const d of decls) {
    if (d.kind === 'property' && d.parentQualified) membersOf(d.parentQualified).set(d.name, d.declaredType);
  }

  const emit = (s: Scope, ref: Omit<RawRef, 'fromQualified'>): void => {
    if (s.from !== null) refs.push({ fromQualified: s.from, ...ref });
  };

  const receiverOf = (target: SyntaxNode, s: Scope): string | undefined => {
    if (target.type === 'simple_identifier') {
      const x = target.text;
      if (s.locals?.has(x)) return s.locals.get(x);
      const own = s.owner ? members.get(s.owner) : undefined;
      if (own?.has(x)) return own.get(x);
      return isUpper(x) ? x : undefined; // `Foo.make()`: receptor estático
    }
    if (target.type === 'navigation_expression') {
      const x = target.childForFieldName('suffix')?.childForFieldName('suffix')?.text;
      if (!x) return undefined;
      if (target.childForFieldName('target')?.type === 'self_expression') return s.owner ? members.get(s.owner)?.get(x) : undefined;
      return isUpper(x) ? x : undefined; // `Outer.Inner.make()`: tipo anidado
    }
    return undefined;
  };

  const walkChildren = (n: SyntaxNode, s: Scope, skipId?: number): void => {
    for (const c of n.namedChildren) if (c.id !== skipId) walk(c, s);
  };

  const typeArgs = (t: SyntaxNode, s: Scope): void => {
    for (const c of t.namedChildren) if (c.type === 'type_arguments') walk(c, s);
  };

  const typeDecl = (n: SyntaxNode, s: Scope): void => {
    const nameNode = n.childForFieldName('name');
    // mismo nombre que RawDecl.name: el último segmento (`extension Outer.Inner` -> `Inner`)
    const name = nameNode ? (nameNode.type === 'user_type' ? typeNameOf(nameNode) : nameNode.text.split('.').pop()) : undefined;
    const decl = nameNode && name ? take('type', n, name) : undefined;
    if (!decl) { walkChildren(n, s, nameNode?.id); return; } // tipo local: cuenta para el decl que lo contiene
    const q = decl.qualified;
    const body = n.childForFieldName('body');
    if (body) {
      for (const c of body.namedChildren) {
        if (PROPERTY_NODES.has(c.type)) for (const [k, t] of bindingsOf(c)) membersOf(q).set(k, t);
      }
    }
    walkChildren(n, { from: q, owner: q, locals: null, generics: withGenerics(s.generics, n) }, nameNode!.id);
  };

  const funcDecl = (n: SyntaxNode, s: Scope): void => {
    const decl = take('function', n, signatureOf(n));
    const inner: Scope = decl
      ? { from: decl.qualified, owner: s.owner, locals: new Map(), generics: withGenerics(s.generics, n) }
      : { ...s, locals: s.locals ?? new Map(), generics: withGenerics(s.generics, n) }; // función anidada
    for (const p of n.namedChildren) {
      if (p.type !== 'parameter') continue;
      const ids = p.namedChildren.filter((c) => c.type === 'simple_identifier');
      const typeNode = p.namedChildren.find((c) => c.type !== 'simple_identifier' && !c.type.endsWith('modifiers') && c.type !== 'attribute');
      const local = ids[ids.length - 1];
      if (local) inner.locals!.set(local.text, receiverTypeOf(typeNode));
    }
    walkChildren(n, inner);
  };

  const propDecl = (n: SyntaxNode, s: Scope): void => {
    let cur = s;
    let isMember = false;
    for (const c of n.namedChildren) {
      if (c.type === 'pattern') {
        const names = patternNames(c);
        const decl = names[0] !== undefined ? take('property', n, names[0]) : undefined;
        for (const extra of names.slice(1)) take('property', n, extra);
        if (decl) {
          isMember = true;
          cur = { from: decl.qualified, owner: s.owner, locals: new Map(), generics: s.generics };
        }
      }
      walk(c, cur);
    }
    if (!isMember && s.locals) for (const [k, t] of bindingsOf(n)) s.locals.set(k, t);
  };

  const call = (n: SyntaxNode, s: Scope): void => {
    const callee = n.namedChildren[0];
    const labels = labelsOf(n.namedChildren.find((c) => c.type === 'call_suffix'));
    if (callee?.type === 'simple_identifier') {
      const name = callee.text;
      if (isUpper(name)) emit(s, { kind: 'construct', name, line: line(callee) });
      else emit(s, { kind: 'call', name, labels, line: line(callee) });
    } else if (callee?.type === 'navigation_expression') {
      const target = callee.childForFieldName('target');
      const m = callee.childForFieldName('suffix')?.childForFieldName('suffix');
      if (target && m?.type === 'simple_identifier') {
        if (isUpper(m.text)) emit(s, { kind: 'construct', name: m.text, line: line(m) }); // Outer.Inner(…)
        else if (target.type === 'self_expression') emit(s, { kind: 'call', name: m.text, labels, line: line(m) });
        else if (target.type !== 'super_expression') {
          const receiver = receiverOf(target, s);
          emit(s, { kind: 'member-call', name: m.text, labels, ...(receiver !== undefined ? { receiver } : {}), line: line(m) });
        }
      }
    }
    walkChildren(n, s);
  };

  const ctor = (n: SyntaxNode, s: Scope): void => {
    const t = n.childForFieldName('constructed_type');
    if (t?.type === 'user_type') {
      const name = typeNameOf(t);
      if (name && !s.generics.has(name)) emit(s, { kind: 'construct', name, line: line(t) });
      typeArgs(t, s);
      walkChildren(n, s, t.id);
    } else {
      walkChildren(n, s); // `[Foo]()`: crea un Array; solo cuenta el uso de Foo
    }
  };

  const walk = (n: SyntaxNode, s: Scope): void => {
    switch (n.type) {
      case 'import_declaration':
      case 'comment':
      case 'multiline_comment':
        return;
      case 'class_declaration':
      case 'protocol_declaration':
        return typeDecl(n, s);
      case 'function_declaration':
      case 'protocol_function_declaration':
      case 'init_declaration':
        return funcDecl(n, s);
      case 'property_declaration':
      case 'protocol_property_declaration':
        return propDecl(n, s);
      case 'call_expression':
        return call(n, s);
      case 'constructor_expression':
        return ctor(n, s);
      case 'user_type': {
        const name = typeNameOf(n);
        if (name && !s.generics.has(name)) emit(s, { kind: 'type', name, line: line(n) });
        return typeArgs(n, s);
      }
      case 'inheritance_specifier': {
        // La herencia sale de RawDecl.inherits; aquí solo los argumentos genéricos.
        const t = n.childForFieldName('inherits_from');
        if (t) typeArgs(t, s);
        return;
      }
      case 'type_parameter':
        // `<T: Foo>`: T no es una referencia; su restricción sí.
        for (const c of n.namedChildren) if (c.type !== 'type_identifier') walk(c, s);
        return;
      default:
        walkChildren(n, s);
    }
  };

  walk(tree.rootNode, { from: null, owner: null, locals: null, generics: new Set() });
  return refs;
}
