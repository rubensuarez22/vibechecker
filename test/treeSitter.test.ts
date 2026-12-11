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
