// Líneas `from..to` de un archivo de texto, leído por partes: se detiene en `to` y nunca carga el
// archivo entero (un .swift generado puede pesar decenas de MB). Sirve a `GET /api/source`.
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

export interface NumberedLine { n: number; text: string }

export async function readLineRange(path: string, from: number, to: number): Promise<NumberedLine[]> {
  const stream = createReadStream(path, { encoding: 'utf8', highWaterMark: 16 * 1024 });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  const out: NumberedLine[] = [];
  let n = 0;
  try {
    for await (const text of rl) {
      n++;
      if (n >= from) out.push({ n, text: text.replace(/\r$/, '') });
      if (n >= to) break;
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return out;
}
