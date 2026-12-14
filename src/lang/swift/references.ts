import type Parser from 'web-tree-sitter';
import type { RawDecl, RawRef } from '../analyzer.js';
import { signatureOf, typeNameOf } from './declarations.js';

type SyntaxNode = Parser.SyntaxNode;

/** Etiqueta de una clausura final (`f { … }`): en la resolución casa con cualquier etiqueta. */
export const TRAILING_LABEL = '*';

/** Tipo conocido de un nombre (parámetro, local o propiedad); undefined = desconocido/inferido. */
type Bindings = Map<string, string | undefined>;

/** Un bloque léxico: sus nombres y el bloque que lo contiene. */
interface Block { vars: Bindings; parent: Block | null }

interface Scope {
  /** qualified del decl más interno (null = fuera de cualquier decl: se ignora). */
  from: string | null;
  /** qualified del tipo o extensión que encierra (para `self.x` y propiedades). */
  owner: string | null;
  /** bloque léxico en curso (parámetros, locales, variables de for/clausura/case); null = fuera de funciones. */
  locals: Block | null;
  /** nombres de parámetros genéricos visibles (no son tipos del proyecto). */
  generics: ReadonlySet<string>;
}

/** Tarea del recorrido iterativo: visitar un nodo o ejecutar una acción posterior. */
type Task = { n: SyntaxNode; s: Scope } | (() => void);

const PROPERTY_NODES = new Set(['property_declaration', 'protocol_property_declaration']);
const UNWRAP_TYPES = new Set(['type_annotation', 'optional_type', 'existential_type', 'opaque_type', 'parenthesized_type']);
const UNWRAP_EXPRS = new Set(['try_expression', 'await_expression', 'parenthesized_expression']);

const isUpper = (s: string): boolean => /^[A-Z]/.test(s);
const line = (n: SyntaxNode): number => n.startPosition.row + 1;

/** `Outer.Inner<X>` -> `Outer.Inner` (sin genéricos). */
function dottedName(userType: SyntaxNode): string | undefined {
  const ids = userType.namedChildren.filter((c) => c.type === 'type_identifier').map((c) => c.text);
  return ids.length > 0 ? ids.join('.') : undefined;
}

/**
 * Tipo de receptor de una anotación: `Foo`, `Foo?`, `any Foo` -> `Foo`; `A.B` -> `A.B`;
 * `[Foo]` -> `Array`; `[K: V]` -> `Dictionary`; funciones/tuplas -> su texto (nunca es un tipo del proyecto).
 */
export function receiverTypeOf(node: SyntaxNode | null | undefined): string | undefined {
  let n = node;
  while (n && UNWRAP_TYPES.has(n.type)) n = n.namedChildren.find((c) => c.type !== 'comment' && c.type !== 'modifiers');
  if (!n) return undefined;
  if (n.type === 'array_type') return 'Array';
  if (n.type === 'dictionary_type') return 'Dictionary';
  if (n.type === 'user_type') return dottedName(n);
  return n.text; // type_identifier, o funciones/tuplas (nunca un tipo del proyecto)
}

/**
 * Ruta de tipo en una expresión: `Foo`, `Outer.Inner` u `os.Logger` (cadena de identificadores
 * cuyo último segmento va en mayúscula; la cabeza puede ser un módulo en minúscula). La ruta
 * completa se conserva para que `os.Logger` no caiga en un `Logger` del proyecto.
 */
function typePath(e: SyntaxNode | null | undefined): string | undefined {
  const parts: string[] = [];
  for (let n = e; n;) {
    if (n.type === 'simple_identifier') {
      if (parts.length === 0 && !isUpper(n.text)) return undefined;
      parts.push(n.text);
      return parts.reverse().join('.');
    }
    if (n.type !== 'navigation_expression') return undefined;
    const m = n.childForFieldName('suffix')?.childForFieldName('suffix');
    if (!m || m.type !== 'simple_identifier' || (parts.length === 0 && !isUpper(m.text))) return undefined;
    parts.push(m.text);
    n = n.childForFieldName('target');
  }
  return undefined;
}

function unwrapExpr(expr: SyntaxNode): SyntaxNode | undefined {
  let e: SyntaxNode | null | undefined = expr;
  while (e && UNWRAP_EXPRS.has(e.type)) e = e.childForFieldName('expr') ?? e.namedChildren[e.namedChildren.length - 1];
  return e ?? undefined;
}

/** Tipo inferible de un valor inicial: `Foo(…)`, `Outer.Inner(…)`, `Gen<T>(…)`, con try/await. */
function inferredTypeOf(expr: SyntaxNode, generics: ReadonlySet<string>): string | undefined {
  const e = unwrapExpr(expr);
  if (!e) return undefined;
  if (e.type === 'constructor_expression') {
    const t = e.childForFieldName('constructed_type');
    return t?.type === 'user_type' ? dottedName(t) : undefined;
  }
  if (e.type !== 'call_expression') return undefined;
  const callee = e.namedChildren[0];
  const path = callee?.type === 'simple_identifier' || callee?.type === 'navigation_expression' ? typePath(callee) : undefined;
  return path && !generics.has(path.split('.')[0]!) ? path : undefined;
}

function patternNames(pattern: SyntaxNode): string[] {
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

/** Nombres que declara una property_declaration con su tipo (anotado o inferido de `T(…)`). */
function bindingsOf(prop: SyntaxNode, generics: ReadonlySet<string>): [string, string | undefined][] {
  const out: [string, string | undefined][] = [];
  let pending: string[] = [];
  const settle = (t: string | undefined): void => {
    for (const n of pending) out.push([n, t]);
    pending = [];
  };
  for (const c of prop.namedChildren) {
    if (c.type === 'pattern') pending.push(...patternNames(c));
    else if (c.type === 'type_annotation') settle(receiverTypeOf(c));
    else if (pending.length > 0 && c.type !== 'value_binding_pattern' && c.type !== 'modifiers') settle(inferredTypeOf(c, generics));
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

/** Nombres ligados en los patrones de un `case` (incluye el nombre del caso: se liga como desconocido, inocuo). */
function casePatternNames(n: SyntaxNode): string[] {
  const out: string[] = [];
  const stack = [n];
  while (stack.length > 0) {
    const c = stack.pop()!;
    if (c.type === 'simple_identifier') out.push(c.text);
    else if (c.type === 'pattern' || c.type === 'switch_pattern') stack.push(...c.namedChildren);
  }
  return out;
}

const child = (s: Scope): Scope => ({ ...s, locals: { vars: new Map(), parent: s.locals } });

/**
 * Referencias crudas de un archivo. `decls` debe venir de `extractDecls` sobre el mismo árbol:
 * cada referencia se atribuye al decl más interno que la contiene sintácticamente
 * (propiedad, función, init o tipo). Lo que no está dentro de ningún decl se ignora.
 * Recorrido iterativo (pila explícita): no desborda con árboles muy profundos.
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

  const stack: Task[] = [];
  /** Encola en orden: la primera tarea se ejecuta primero. */
  const schedule = (tasks: Task[]): void => {
    for (let i = tasks.length - 1; i >= 0; i--) stack.push(tasks[i]!);
  };
  const kids = (n: SyntaxNode, s: Scope, skipId?: number): Task[] =>
    n.namedChildren.filter((c) => c.id !== skipId).map((c) => ({ n: c, s }));

  const emit = (s: Scope, ref: Omit<RawRef, 'fromQualified'>): void => {
    if (s.from !== null) refs.push({ fromQualified: s.from, ...ref });
  };

  /** Tipo de un nombre: bloques léxicos (de dentro hacia fuera) y luego propiedades del tipo. */
  const typeOfName = (x: string, s: Scope): { found: boolean; type: string | undefined } => {
    for (let b = s.locals; b !== null; b = b.parent) if (b.vars.has(x)) return { found: true, type: b.vars.get(x) };
    const own = s.owner ? members.get(s.owner) : undefined;
    if (own?.has(x)) return { found: true, type: own.get(x) };
    return { found: false, type: undefined };
  };

  const receiverOf = (target: SyntaxNode, s: Scope): string | undefined => {
    let t = target;
    // `x!.m()` / `x?.m()`: el tipo conocido de x
    while (t.type === 'postfix_expression' || UNWRAP_EXPRS.has(t.type)) {
      const inner = t.childForFieldName('target') ?? t.childForFieldName('expr');
      if (!inner) break;
      t = inner;
    }
    if (t.type === 'simple_identifier') {
      const hit = typeOfName(t.text, s);
      if (hit.found) return hit.type;
      return isUpper(t.text) && !s.generics.has(t.text) ? t.text : undefined; // `Foo.make()`: receptor estático
    }
    if (t.type === 'navigation_expression') {
      if (t.childForFieldName('target')?.type === 'self_expression') {
        const x = t.childForFieldName('suffix')?.childForFieldName('suffix')?.text;
        return x && s.owner ? members.get(s.owner)?.get(x) : undefined;
      }
      return typePath(t); // `Outer.Inner.make()`: tipo anidado
    }
    return undefined;
  };

  /** Tipo del valor de un `if let x = v` / `guard let x = v`. */
  const typeOfValue = (v: SyntaxNode, s: Scope): string | undefined =>
    inferredTypeOf(v, s.generics) ?? receiverOf(v, s);

  /** Ligaduras de las condiciones de if/guard/while: `let x = v`, `let x` (abreviado) y `case let`. */
  const conditionBindings = (n: SyntaxNode, outer: Scope): [string, string | undefined][] => {
    const out: [string, string | undefined][] = [];
    // `if let a = o, let b = a`: cada valor ve las ligaduras anteriores de la misma condición
    const s = child(outer);
    const bind = (k: string, t: string | undefined): void => { out.push([k, t]); s.locals!.vars.set(k, t); };
    for (let i = 0; i < n.childCount; i++) {
      const field = n.fieldNameForChild(i);
      const c = n.child(i)!;
      if (field === 'bound_identifier') {
        const next = n.child(i + 1);
        if (next?.type === '=') {
          const value = n.child(i + 2);
          bind(c.text, value ? typeOfValue(value, s) : undefined);
        } else {
          bind(c.text, typeOfName(c.text, s).type); // `if let x {`
        }
      } else if (field === 'condition' && c.type === 'pattern') {
        for (const name of casePatternNames(c)) bind(name, undefined);
      }
    }
    return out;
  };

  const typeArgs = (t: SyntaxNode, s: Scope): Task[] =>
    t.namedChildren.filter((c) => c.type === 'type_arguments').map((c) => ({ n: c, s }));

  const typeDecl = (n: SyntaxNode, s: Scope): void => {
    const nameNode = n.childForFieldName('name');
    // mismo nombre que RawDecl.name: el último segmento (`extension Outer.Inner` -> `Inner`)
    const name = nameNode ? (nameNode.type === 'user_type' ? typeNameOf(nameNode) : nameNode.text.split('.').pop()) : undefined;
    const decl = nameNode && name ? take('type', n, name) : undefined;
    if (!decl) { schedule(kids(n, s, nameNode?.id)); return; } // tipo local: cuenta para el decl que lo contiene
    const q = decl.qualified;
    const generics = withGenerics(s.generics, n);
    const body = n.childForFieldName('body');
    if (body) {
      for (const c of body.namedChildren) {
        if (PROPERTY_NODES.has(c.type)) for (const [k, t] of bindingsOf(c, generics)) membersOf(q).set(k, t);
      }
    }
    schedule(kids(n, { from: q, owner: q, locals: null, generics }, nameNode!.id));
  };

  const funcDecl = (n: SyntaxNode, s: Scope): void => {
    const decl = take('function', n, signatureOf(n));
    const generics = withGenerics(s.generics, n);
    // Un miembro empieza un ámbito nuevo; una función anidada ve el bloque exterior, pero sus
    // parámetros van a su propio bloque.
    const inner: Scope = decl
      ? { from: decl.qualified, owner: s.owner, locals: { vars: new Map(), parent: null }, generics }
      : { ...s, locals: { vars: new Map(), parent: s.locals }, generics };
    for (const p of n.namedChildren) {
      if (p.type !== 'parameter') continue;
      const ids = p.namedChildren.filter((c) => c.type === 'simple_identifier');
      const typeNode = p.namedChildren.find((c) => c.type !== 'simple_identifier' && !c.type.endsWith('modifiers') && c.type !== 'attribute');
      const local = ids[ids.length - 1];
      if (local) inner.locals!.vars.set(local.text, receiverTypeOf(typeNode));
    }
    schedule(kids(n, inner));
  };

  const propDecl = (n: SyntaxNode, s: Scope): void => {
    let cur = s;
    let isMember = false;
    const tasks: Task[] = [];
    for (const c of n.namedChildren) {
      if (c.type === 'pattern') {
        const names = patternNames(c);
        const decl = names[0] !== undefined ? take('property', n, names[0]) : undefined;
        for (const extra of names.slice(1)) take('property', n, extra);
        if (decl) {
          isMember = true;
          cur = { from: decl.qualified, owner: s.owner, locals: { vars: new Map(), parent: null }, generics: s.generics };
        }
      }
      tasks.push({ n: c, s: cur });
    }
    const block = s.locals;
    if (!isMember && block) {
      // una local se ve después de su declaración, en su bloque
      tasks.push(() => { for (const [k, t] of bindingsOf(n, s.generics)) block.vars.set(k, t); });
    }
    schedule(tasks);
  };

  const call = (n: SyntaxNode, s: Scope): void => {
    const callee = n.namedChildren[0];
    const labels = labelsOf(n.namedChildren.find((c) => c.type === 'call_suffix'));
    if (callee?.type === 'simple_identifier') {
      const name = callee.text;
      if (isUpper(name)) { if (!s.generics.has(name)) emit(s, { kind: 'construct', name, line: line(callee) }); }
      else emit(s, { kind: 'call', name, labels, line: line(callee) });
    } else if (callee?.type === 'navigation_expression') {
      const target = callee.childForFieldName('target');
      const m = callee.childForFieldName('suffix')?.childForFieldName('suffix');
      if (target && m?.type === 'simple_identifier') {
        if (isUpper(m.text)) {
          // Outer.Inner(…) / os.Logger(…): ruta completa; si la cabeza no es una ruta de tipo, nada
          const path = typePath(callee);
          if (path) emit(s, { kind: 'construct', name: path, line: line(m) });
        }
        else if (target.type === 'self_expression') emit(s, { kind: 'call', name: m.text, labels, line: line(m) });
        else if (target.type !== 'super_expression') {
          const receiver = receiverOf(target, s);
          emit(s, { kind: 'member-call', name: m.text, labels, ...(receiver !== undefined ? { receiver } : {}), line: line(m) });
        }
      }
    }
    schedule(kids(n, s));
  };

  const ctor = (n: SyntaxNode, s: Scope): void => {
    const t = n.childForFieldName('constructed_type');
    if (t?.type === 'user_type') {
      const name = dottedName(t);
      if (name && !s.generics.has(name.split('.')[0]!)) emit(s, { kind: 'construct', name, line: line(t) });
      schedule([...typeArgs(t, s), ...kids(n, s, t.id)]);
    } else {
      schedule(kids(n, s)); // `[Foo]()`: crea un Array; solo cuenta el uso de Foo
    }
  };

  /** if / while: las condiciones se evalúan fuera; lo ligado se ve en los cuerpos. */
  const conditional = (n: SyntaxNode, s: Scope): void => {
    const inner = child(s);
    for (const [k, t] of conditionBindings(n, s)) inner.locals!.vars.set(k, t);
    const tasks: Task[] = [];
    let inElse = false; // la rama else no ve lo ligado en las condiciones
    for (let i = 0; i < n.childCount; i++) {
      const c = n.child(i)!;
      if (c.type === 'else') inElse = true;
      if (!c.isNamed) continue;
      const field = n.fieldNameForChild(i);
      tasks.push({ n: c, s: inElse || field === 'condition' || field === 'bound_identifier' ? s : inner });
    }
    schedule(tasks);
  };

  /** guard: lo ligado se ve después del guard, en el bloque que lo contiene. */
  const guard = (n: SyntaxNode, s: Scope): void => {
    const bound = conditionBindings(n, s);
    const block = s.locals;
    schedule([...kids(n, s), () => { if (block) for (const [k, t] of bound) block.vars.set(k, t); }]);
  };

  const forIn = (n: SyntaxNode, s: Scope): void => {
    const inner = child(s);
    const tasks: Task[] = [];
    for (let i = 0; i < n.childCount; i++) {
      const c = n.child(i)!;
      if (!c.isNamed) continue;
      const field = n.fieldNameForChild(i);
      if (field === 'item') for (const name of casePatternNames(c)) inner.locals!.vars.set(name, undefined);
      tasks.push({ n: c, s: field === 'collection' ? s : inner });
    }
    schedule(tasks);
  };

  const lambda = (n: SyntaxNode, s: Scope): void => {
    const inner = child(s);
    const fnType = n.namedChildren.find((c) => c.type === 'lambda_function_type');
    const params = fnType?.namedChildren.find((c) => c.type === 'lambda_function_type_parameters');
    for (const p of params?.namedChildren ?? []) {
      if (p.type !== 'lambda_parameter') continue;
      const ids = p.namedChildren.filter((c) => c.type === 'simple_identifier');
      const typeNode = p.namedChildren.find((c) => c.type !== 'simple_identifier' && !c.type.endsWith('modifiers') && c.type !== 'attribute');
      const local = ids[ids.length - 1];
      if (local) inner.locals!.vars.set(local.text, typeNode ? receiverTypeOf(typeNode) : undefined);
    }
    schedule(kids(n, inner));
  };

  const caseScope = (n: SyntaxNode, s: Scope): void => {
    const inner = child(s);
    if (n.type === 'switch_entry') {
      for (const c of n.namedChildren) {
        if (c.type === 'switch_pattern') for (const name of casePatternNames(c)) inner.locals!.vars.set(name, undefined);
      }
    } else {
      const err = n.childForFieldName('error');
      const names = err ? casePatternNames(err) : ['error'];
      for (const name of names) inner.locals!.vars.set(name, undefined);
    }
    schedule(kids(n, inner));
  };

  const visit = (n: SyntaxNode, s: Scope): void => {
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
      case 'statements':
        return schedule(kids(n, child(s)));
      case 'if_statement':
      case 'while_statement':
        return conditional(n, s);
      case 'guard_statement':
        return guard(n, s);
      case 'for_statement':
        return forIn(n, s);
      case 'lambda_literal':
        return lambda(n, s);
      case 'switch_entry':
      case 'catch_block':
        return caseScope(n, s);
      case 'user_type': {
        const name = dottedName(n);
        if (name && !s.generics.has(name.split('.')[0]!)) emit(s, { kind: 'type', name, line: line(n) });
        return schedule(typeArgs(n, s));
      }
      case 'inheritance_specifier': {
        // La herencia sale de RawDecl.inherits; aquí solo los argumentos genéricos.
        const t = n.childForFieldName('inherits_from');
        if (t) schedule(typeArgs(t, s));
        return;
      }
      case 'type_parameter':
        // `<T: Foo>`: T no es una referencia; su restricción sí.
        return schedule(n.namedChildren.filter((c) => c.type !== 'type_identifier').map((c) => ({ n: c, s })));
      default:
        schedule(kids(n, s));
    }
  };

  stack.push({ n: tree.rootNode, s: { from: null, owner: null, locals: null, generics: new Set() } });
  while (stack.length > 0) {
    const t = stack.pop()!;
    if (typeof t === 'function') t();
    else visit(t.n, t.s);
  }
  return refs;
}
