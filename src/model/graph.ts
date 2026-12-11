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
  awaitingConfirmation?: boolean;
}

export interface Graph {
  nodes: Map<NodeId, GraphNode>;
  edges: Map<string, GraphEdge>;
}
