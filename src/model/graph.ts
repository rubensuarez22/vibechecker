// Tipos compartidos núcleo <-> web.
export type NodeId = string; // `${relFile}#${qualifiedName}` o `group:${path}`
export type NodeKind = 'group' | 'type' | 'function' | 'property';
export type SymbolKind =
  | 'class' | 'struct' | 'enum' | 'protocol' | 'actor' | 'extension'
  | 'function' | 'initializer' | 'property';
export type Origin = 'production' | 'test' | 'debug' | 'other-target';
export type EdgeKind = 'uses' | 'calls' | 'creates' | 'implements' | 'inherits';
export type Confidence = 'confirmed' | 'probable' | 'ambiguous';
export type HealthState = 'ok' | 'attention' | 'risk' | 'no-data' | 'stale';

/** 1-based. */
export interface SourceRange { startLine: number; endLine: number }

export interface GraphNode {
  id: NodeId;
  kind: NodeKind;
  name: string;
  parent: NodeId | null;
  symbolKind?: SymbolKind;
  file?: string;
  range?: SourceRange;
  nameLine?: number;
  layer?: string;
  layerGuessed?: boolean;
  origin: Origin;
  parseError?: boolean;
}

export interface GraphEdge {
  id: string;
  from: NodeId;
  to: NodeId;
  kind: EdgeKind;
  confidence: Confidence;
  candidates?: NodeId[];
  evidence: { file: string; line: number };
  /**
   * Los demás usos que esta misma arista resume (mismo origen, destino y tipo), ordenados por
   * archivo y línea; dos usos en una línea aparecen dos veces. Ausente si hay uno solo.
   */
  moreEvidence?: { file: string; line: number }[];
  awaitingConfirmation?: boolean;
}

/**
 * Referencia de la capa rápida cuya propia lista de candidatas pasa del tope
 * (`maxAmbiguousCandidates`): no se dibuja arista, se anota en el nodo que llama
 * ("sin resolver, N candidatos"). Cubre todo tipo de arista (`kind`: calls, uses, creates,
 * implements, inherits); el nombre "Call" se conserva por compatibilidad.
 */
export interface UnresolvedCall {
  from: NodeId;
  kind: EdgeKind;
  /** Nombre base llamado (`run`) o tipo referido (`Item`). */
  name: string;
  /** Etiquetas de la llamada (`run(x:)` -> ['x']; '*' = closure final). Ausente si no hay. */
  labels?: string[];
  candidateCount: number;
  /** Capas distintas (ids) de las candidatas que tienen capa, ordenadas. */
  candidateLayers: string[];
  /** Cuántas candidatas no tienen capa; ausente si todas la tienen. */
  unlayeredCandidates?: number;
  evidence: { file: string; line: number };
  /** Archivo con índice viejo: la capa exacta aún no lo confirma. */
  awaitingConfirmation?: boolean;
}

export interface Graph {
  nodes: Map<NodeId, GraphNode>;
  edges: Map<string, GraphEdge>;
  unresolved: UnresolvedCall[];
}
