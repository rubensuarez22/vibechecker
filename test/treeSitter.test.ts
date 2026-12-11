import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { loadSwiftParser } from '../src/lang/treeSitter.js';

describe('tree-sitter Swift', () => {
  it('parsea Swift y encuentra una struct', async () => {
    const p = await loadSwiftParser();
    const tree = p.parse('struct Order { let items: [String] }');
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

  it('parsea 50 veces el mismo fuente sin nodos ERROR/MISSING', async () => {
    const p = await loadSwiftParser();
    for (let i = 0; i < 50; i++) {
      expect(p.parse(source).rootNode.hasError, `parseo #${i}`).toBe(false);
    }
  });

  it('parsea un raw string #"…"# tras parseos previos', async () => {
    const p = await loadSwiftParser();
    const raw = 'let s = #"a "quoted" \\(x) value"#\nlet t = 1\n';
    expect(p.parse(raw).rootNode.hasError).toBe(false);
  });
});
