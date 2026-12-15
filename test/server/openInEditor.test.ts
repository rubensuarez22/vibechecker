import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { defaultConfig } from '../../src/core/config.js';
import type { GraphNode } from '../../src/model/graph.js';
import { editorCommand, openInEditor } from '../../src/server/openInEditor.js';

const root = '/proj';
const swiftNode = (extra: Partial<GraphNode> = {}): GraphNode => ({
  id: 'A.swift#A', kind: 'type', name: 'A', parent: null, file: 'Sources/A.swift',
  range: { startLine: 10, endLine: 30 }, nameLine: 18, origin: 'production', ...extra,
});
const abs = resolve(root, 'Sources/A.swift');

describe('editorCommand', () => {
  it('uses xed --line for Swift on darwin', () => {
    expect(editorCommand(swiftNode(), root, defaultConfig(), 'darwin')).toEqual({ cmd: 'xed', args: ['--line', '18', abs] });
  });
  it('uses code --goto elsewhere', () => {
    expect(editorCommand(swiftNode(), root, defaultConfig(), 'linux')).toEqual({ cmd: 'code', args: ['--goto', `${abs}:18`] });
  });
  it('falls back to range start, then 1', () => {
    expect(editorCommand(swiftNode({ nameLine: undefined }), root, defaultConfig(), 'darwin').args[1]).toBe('10');
    expect(editorCommand(swiftNode({ nameLine: undefined, range: undefined }), root, defaultConfig(), 'darwin').args[1]).toBe('1');
  });
  it('an explicit line overrides the node line', () => {
    expect(editorCommand(swiftNode(), root, defaultConfig(), 'darwin', 29)).toEqual({ cmd: 'xed', args: ['--line', '29', abs] });
    expect(editorCommand(swiftNode(), root, defaultConfig(), 'linux', 29)).toEqual({ cmd: 'code', args: ['--goto', `${abs}:29`] });
  });
  it('config.editor wins and uses that editor argument form', () => {
    const cfg = { ...defaultConfig(), editor: 'cursor' as const };
    expect(editorCommand(swiftNode(), root, cfg, 'darwin')).toEqual({ cmd: 'cursor', args: ['--goto', `${abs}:18`] });
    expect(editorCommand(swiftNode(), root, { ...cfg, editor: 'xed' }, 'linux')).toEqual({ cmd: 'xed', args: ['--line', '18', abs] });
    expect(editorCommand(swiftNode(), root, { ...cfg, editor: 'code' }, 'darwin')).toEqual({ cmd: 'code', args: ['--goto', `${abs}:18`] });
  });
});

describe('openInEditor', () => {
  it('runs the command through the injected executor', async () => {
    const exec = vi.fn().mockResolvedValue(undefined);
    await openInEditor(swiftNode(), root, defaultConfig(), exec, 'darwin');
    expect(exec).toHaveBeenCalledWith('xed', ['--line', '18', abs]);
  });
  it('rejects with a readable message when the editor fails to start', async () => {
    const exec = vi.fn().mockRejectedValue(new Error('spawn xed ENOENT'));
    await expect(openInEditor(swiftNode(), root, defaultConfig(), exec, 'darwin')).rejects.toThrow(/xed/);
  });
});
