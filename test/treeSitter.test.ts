import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { loadSwiftParser } from '../src/lang/treeSitter.js';

describe('tree-sitter Swift', () => {
  it('parsea Swift y encuentra una struct', async () => {
    const p = await loadSwiftParser();
    const tree = p.parse('struct Order { let items: [String] }')!;
    expect(tree.rootNode.hasError).toBe(false);
    // tree-sitter-swift modela struct como class_declaration
    expect(tree.rootNode.descendantsOfType('class_declaration').length).toBe(1);
  });
});

describe('tree-sitter Swift: regresión del scanner externo', () => {
  const source = readFileSync(
    fileURLToPath(
      new URL(
        '../fixtures/swift/Basic/Sources/Basic/Presentation/CheckoutViewModel.swift',
        import.meta.url,
      ),
    ),
    'utf8',
  );

  // Guarda del scanner externo parcheado (vendor/tree-sitter-swift/scanner.patch): alterna
  // fuentes distintas con el MISMO parser, porque el estado del scanner persiste entre parseos.
  // Cubre calloc(0) (estado sin reservar), el reset en deserialize() con buffer corto
  // (`length < 4`, tras un raw string) y las rutas BANG/FAKE_TRY_BANG (`try!`, `x!`, `??`).
  // Nota: la correccion `1ULL << FAKE_TRY_BANG` no se pudo hacer fallar con el wasm antiguo.
  const sources: { name: string; code: string; type: string; count: number }[] = [
    { name: 'raw string', code: 'let s = #"a "q" \\(x)"#\nlet t = 1\n', type: 'property_declaration', count: 2 },
    {
      name: 'bang / try! / ??',
      code: 'func f(a: Int?, b: Int) -> Int {\n  let x = try! g()\n  let y = a!\n  return (a ?? b) + x + y\n}\n',
      type: 'call_expression',
      count: 1,
    },
    { name: 'CheckoutViewModel', code: source, type: 'class_declaration', count: -1 },
    { name: 'corto', code: 'let a = 1', type: 'property_declaration', count: 1 },
  ];

  it('alterna fuentes distintas 100 veces sin ERROR/MISSING y con estructura esperada', async () => {
    const p = await loadSwiftParser();
    const expected = p.parse(source)!.rootNode.descendantsOfType('class_declaration').length;
    expect(expected).toBeGreaterThan(0);
    for (let i = 0; i < 100; i++) {
      for (const s of sources) {
        const root = p.parse(s.code)!.rootNode;
        expect(root.hasError, `${s.name} #${i}`).toBe(false);
        const want = s.count === -1 ? expected : s.count;
        expect(root.descendantsOfType(s.type).length, `${s.name} #${i}`).toBe(want);
      }
    }
  });

  it('parsea un raw string #"…"# tras parseos previos', async () => {
    // Depende de ejecutarse DESPUES de parseos anteriores (estado residual del scanner).
    const p = await loadSwiftParser();
    p.parse(source);
    const raw = 'let s = #"a "quoted" \\(x) value"#\nlet t = 1\n';
    expect(p.parse(raw)!.rootNode.hasError).toBe(false);
  });
});
