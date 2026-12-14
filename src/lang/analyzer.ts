import type {
  GraphEdge, GraphNode, NodeKind, Origin, SourceRange, SymbolKind, UnresolvedCall,
} from '../model/graph.js';
import type { Steps } from '../model/steps.js';

export interface RawDecl {
  qualified: string;
  name: string;
  symbolKind: SymbolKind;
  kind: NodeKind;
  range: SourceRange;
  nameLine: number;
  parentQualified: string | null;
  declaredType?: string;
  inherits: string[];
}

export interface RawRef {
  fromQualified: string;
  kind: 'type' | 'call' | 'construct' | 'member-call';
  name: string;
  labels?: string[];
  receiver?: string;
  line: number;
}

export interface FunctionStats { qualified: string; lines: number; complexity: number }

export interface FileFacts {
  file: string;
  decls: RawDecl[];
  refs: RawRef[];
  stats: FunctionStats[];
  imports: string[];
  debugRanges: SourceRange[];
  parseError: boolean;
  skipped?: 'too-large';
}

export interface Placement { groups: string[]; layer: string | null; layerGuessed: boolean }

export interface ResolveContext {
  sourceRootOf(relFile: string): string;
  place(relFile: string): Placement;
  originOf(relFile: string): Origin;
  /** Tope de candidatas de una arista ambigua (por defecto 5); con más, la llamada queda sin resolver. */
  maxAmbiguousCandidates?: number;
}

export interface FastAnalyzer {
  language: 'swift';
  extensions: string[];
  analyzeFile(relFile: string, source: string): FileFacts;
  resolve(
    all: ReadonlyMap<string, FileFacts>,
    ctx: ResolveContext,
  ): { nodes: GraphNode[]; edges: GraphEdge[]; unresolved: UnresolvedCall[] };
  /** `resolve` por pasos (cede cada tanto); misma salida. Opcional. */
  resolveSteps?(
    all: ReadonlyMap<string, FileFacts>,
    ctx: ResolveContext,
  ): Steps<{ nodes: GraphNode[]; edges: GraphEdge[]; unresolved: UnresolvedCall[] }>;
}

export interface ExactStatus { available: boolean; reason?: string; indexedFiles: number; staleFiles: number }

export interface ExactSymbol { usr: string; name: string; kind: string; file: string; line: number }

export interface ExactOccurrence {
  usr: string;
  file: string;
  line: number;
  roles: string[];
  containerUsr?: string;
  relatedUsr?: string;
}

export interface ExactFacts {
  symbols: ExactSymbol[];
  occurrences: ExactOccurrence[];
  unitDates: Map<string, number>;
}

export interface ExactIndexer {
  language: 'swift';
  load(projectRoot: string, files: string[]): Promise<ExactFacts | { unavailable: string }>;
}
