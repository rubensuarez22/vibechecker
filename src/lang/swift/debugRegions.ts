import type { SourceRange } from '../../model/graph.js';

interface Frame { start: number; debug: boolean }

/** Una condición cuenta como debug si menciona DEBUG sin negarlo (`!DEBUG`). */
function isDebugCondition(cond: string): boolean {
  const c = cond
    .replace(/\/\/.*$/, '')
    .replace(/!\s*\([^()]*\bDEBUG\b[^()]*\)/g, '')
    .replace(/!\s*DEBUG\b/g, '');
  return /\bDEBUG\b/.test(c);
}

/**
 * Rangos (1-based, inclusivos) de las ramas `#if`/`#elseif` cuya condición es DEBUG.
 * Cada rango va de la directiva que abre la rama a la que la cierra
 * (`#elseif`/`#else`/`#endif`). La rama `#else` nunca es debug.
 */
export function debugRanges(source: string): SourceRange[] {
  const out: SourceRange[] = [];
  const stack: Frame[] = [];
  const close = (f: Frame, line: number): void => {
    if (f.debug) out.push({ startLine: f.start, endLine: line });
  };
  const lines = source.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  lines.forEach((raw, i) => {
    const line = i + 1;
    const t = raw.trimStart();
    let m: RegExpMatchArray | null;
    if ((m = t.match(/^#if\b(.*)$/))) {
      stack.push({ start: line, debug: isDebugCondition(m[1] ?? '') });
    } else if ((m = t.match(/^#elseif\b(.*)$/))) {
      const f = stack.pop();
      if (f) close(f, line);
      stack.push({ start: line, debug: isDebugCondition(m[1] ?? '') });
    } else if (/^#else\b/.test(t)) {
      const f = stack.pop();
      if (f) close(f, line);
      stack.push({ start: line, debug: false });
    } else if (/^#endif\b/.test(t)) {
      const f = stack.pop();
      if (f) close(f, line);
    }
  });
  // archivo a medias: las ramas debug sin cerrar llegan hasta la última línea
  for (const f of stack) close(f, lines.length);
  return out.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
}
