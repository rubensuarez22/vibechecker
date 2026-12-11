import { describe, it, expect } from 'vitest';
import { nodeId, groupId, edgeId } from '../src/model/ids.js';

describe('ids', () => {
  it('arma ids estables', () => {
    expect(nodeId('Sources/A/Order.swift', 'Order.init(items:)')).toBe('Sources/A/Order.swift#Order.init(items:)');
    expect(groupId('Sources/A')).toBe('group:Sources/A');
    expect(edgeId('a', 'b', 'calls')).toBe('a->b:calls');
  });
});
