import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll } from 'vitest';
import type { Parser } from 'web-tree-sitter';
import { loadSwiftParser } from '../../src/lang/treeSitter.js';
import { extractDecls, typeNameOf } from '../../src/lang/swift/declarations.js';

const fx = (p: string): string =>
  readFileSync(fileURLToPath(new URL(`../../fixtures/swift/Basic/Sources/Basic/${p}`, import.meta.url)), 'utf8');

let parser: Parser;
beforeAll(async () => { parser = await loadSwiftParser(); });
const decls = (src: string) => extractDecls(parser.parse(src)!, src);

describe('extractDecls', () => {
  it('PlaceOrderUseCase: tipo, propiedad y función', () => {
    const src = fx('Domain/PlaceOrderUseCase.swift');
    const d = decls(src);
    expect(d.map((x) => x.qualified)).toEqual([
      'PlaceOrderUseCase', 'PlaceOrderUseCase.repository', 'PlaceOrderUseCase.execute(items:)',
    ]);
    const [type, prop, fn] = d;
    expect(type).toMatchObject({ symbolKind: 'struct', kind: 'type', name: 'PlaceOrderUseCase', parentQualified: null, range: { startLine: 1, endLine: 9 }, nameLine: 1 });
    expect(prop).toMatchObject({ symbolKind: 'property', kind: 'property', declaredType: 'OrderRepositorying', parentQualified: 'PlaceOrderUseCase', nameLine: 2 });
    expect(fn).toMatchObject({ symbolKind: 'function', kind: 'function', name: 'execute(items:)', range: { startLine: 4, endLine: 8 } });
  });

  it('inherits y funciones con etiqueta _', () => {
    const d = decls(fx('Data/OrderRepository.swift'));
    expect(d[0]).toMatchObject({ qualified: 'OrderRepository', symbolKind: 'class', inherits: ['OrderRepositorying'] });
    expect(d[1]!.qualified).toBe('OrderRepository.submit(_:)');
  });

  it('protocolo y miembros requeridos', () => {
    const d = decls(fx('Domain/OrderRepositorying.swift'));
    expect(d.map((x) => [x.qualified, x.symbolKind])).toEqual([
      ['OrderRepositorying', 'protocol'], ['OrderRepositorying.submit(_:)', 'function'],
    ]);
  });

  it('init, optional y array en declaredType', () => {
    const d = decls(fx('Presentation/CheckoutViewModel.swift'));
    const by = Object.fromEntries(d.map((x) => [x.qualified, x]));
    expect(by['CheckoutViewModel.init(useCase:)']).toMatchObject({ symbolKind: 'initializer', kind: 'function' });
    expect(by['CheckoutViewModel.useCase']!.declaredType).toBe('PlaceOrderUseCase');
    expect(by['CheckoutViewModel.caches']!.declaredType).toBe('Cache');
    expect(by['CheckoutViewModel.backdoor']!.declaredType).toBeUndefined();
    expect(decls(fx('Data/Cache.swift')).find((x) => x.name === 'store')!.declaredType).toBe('Store');
  });

  it('declaraciones dentro de #if DEBUG', () => {
    const d = decls(fx('Data/FakeOrderRepository.swift'));
    expect(d.map((x) => x.qualified)).toEqual(['FakeOrderRepository', 'FakeOrderRepository.submit(_:)']);
  });

  it('extensión: miembros cuelgan del tipo extendido y se registran conformances', () => {
    const d = decls('extension Order: Codable {\n  func total() -> Int { 0 }\n}\n');
    expect(d[0]).toMatchObject({ qualified: 'Order', symbolKind: 'extension', kind: 'type', inherits: ['Codable'], parentQualified: null });
    expect(d[1]).toMatchObject({ qualified: 'Order.total()', parentQualified: 'Order', symbolKind: 'function' });
  });

  it('tipos anidados, funciones top-level y varias propiedades', () => {
    const d = decls('enum Outer { struct Inner { var a: Int?, b: [String] = [] } }\nfunc top(x a: Int, _ b: Int) {}\nactor Ac {}\nextension Outer.Inner { func f() {} }');
    expect(d.map((x) => x.qualified)).toEqual([
      'Outer', 'Outer.Inner', 'Outer.Inner.a', 'Outer.Inner.b', 'top(x:_:)', 'Ac', 'Outer.Inner', 'Outer.Inner.f()',
    ]);
    expect(d[1]!.parentQualified).toBe('Outer');
    expect(d[2]).toMatchObject({ declaredType: 'Int' });
    expect(d[3]).toMatchObject({ declaredType: 'String' });
    expect(d[4]!.parentQualified).toBeNull();
    expect(d[5]!.symbolKind).toBe('actor');
  });

  it('typeNameOf quita any/some/?/[]', () => {
    const src = 'struct S { var a: any P; var b: some View; var c: [Foo]?; var d: Bar!; var e: [K: V]; var f: Foo.Baz<X> }';
    const names = decls(src).filter((x) => x.kind === 'property').map((x) => x.declaredType);
    expect(names).toEqual(['P', 'View', 'Foo', 'Bar', undefined, 'Baz']);
    expect(typeNameOf(undefined)).toBeUndefined();
  });

  it('inherits conserva el nombre calificado completo (sin genéricos)', () => {
    const d = decls('class A: Foundation.X, UIKit.UIView, P, Base<Int> {}\n');
    expect(d[0]!.inherits).toEqual(['Foundation.X', 'UIKit.UIView', 'P', 'Base']);
  });

  it('declEntries iterativo: 5000 bloques ERROR/tipos anidados no desbordan la pila', () => {
    const src = 'struct A {\n' + 'struct B {\n'.repeat(5000) + '}\n'.repeat(5000) + '}\n';
    const d = decls(src);
    expect(d).toHaveLength(5001);
    expect(d[5000]!.qualified.split('.')).toHaveLength(5001);
  });
});
