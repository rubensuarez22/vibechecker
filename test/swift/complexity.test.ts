import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll } from 'vitest';
import type { Parser } from 'web-tree-sitter';
import { loadSwiftParser } from '../../src/lang/treeSitter.js';
import { functionStats } from '../../src/lang/swift/complexity.js';

let parser: Parser;
beforeAll(async () => { parser = await loadSwiftParser(); });
const stats = (src: string) => functionStats(parser.parse(src)!);

describe('functionStats', () => {
  it('execute(items:) tiene complejidad 2 y lines = end - start + 1', () => {
    const src = readFileSync(fileURLToPath(new URL('../../fixtures/swift/Basic/Sources/Basic/Domain/PlaceOrderUseCase.swift', import.meta.url)), 'utf8');
    expect(stats(src)).toEqual([{ qualified: 'PlaceOrderUseCase.execute(items:)', lines: 5, complexity: 2 }]);
  });

  it('if, guard, for, case, && y ?? dan 7', () => {
    const src = `func f(a: Int?, b: Bool, c: Bool) -> Int {
  if b { return 1 }
  guard c else { return 2 }
  for _ in 0..<3 {}
  switch a { case 1: break
  default: break }
  let x = b && c
  return a ?? 0
}`;
    expect(stats(src)).toEqual([{ qualified: 'f(a:b:c:)', lines: 9, complexity: 7 }]);
  });

  it('else if, while, repeat, catch, ||, case múltiple; default no cuenta', () => {
    const src = `func g() {
  if a {} else if b {}
  while q {}
  repeat {} while q
  do {} catch {}
  let v = a || b
  switch s { case 1, 2: break
  case 3: break
  default: break }
}`;
    expect(stats(src)[0]!.complexity).toBe(1 + 2 + 1 + 1 + 1 + 1 + 2);
  });

  it('closures cuentan en la función; funciones anidadas se miden aparte', () => {
    const src = `func outer() {
  let c = { if a {} }
  func inner() { if b {}; if c {} }
  if d {}
}`;
    expect(stats(src)).toEqual([
      { qualified: 'outer()', lines: 5, complexity: 3 },
      { qualified: 'outer().inner()', lines: 1, complexity: 3 },
    ]);
  });

  it('init y funciones sin cuerpo (protocolo)', () => {
    const s = stats('struct A { init(x: Int) { if x > 0 {} } }\nprotocol P { func h() }');
    expect(s).toEqual([{ qualified: 'A.init(x:)', lines: 1, complexity: 2 }]);
  });
});

describe('functionStats en árboles muy profundos (recorrido iterativo)', () => {
  it('5000 if anidados: complejidad 5001, sin desbordar la pila', () => {
    const src = 'func f(x: Bool) {\n' + 'if x {\n'.repeat(5000) + '}\n'.repeat(5000) + '}\n';
    expect(stats(src)).toEqual([{ qualified: 'f(x:)', lines: 10002, complexity: 5001 }]);
  });

  it('5000 llamadas encadenadas y funciones anidadas en orden', () => {
    const src = 'struct A {\n  func f() {\n    v' + '.m()'.repeat(5000) + '\n    func g() { if a {} }\n    func h() {}\n  }\n}\n';
    expect(stats(src)).toEqual([
      { qualified: 'A.f()', lines: 5, complexity: 1 },
      { qualified: 'A.f().g()', lines: 1, complexity: 2 },
      { qualified: 'A.f().h()', lines: 1, complexity: 1 },
    ]);
  });
});
