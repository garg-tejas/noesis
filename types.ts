export type SourceType = 'twitter' | 'blog' | 'youtube' | 'substack' | 'other';

export interface DistilledContent {
  core_ideas: string[];
  context: string;
  actionables: string[];
  tags: string[];
  quality_score: number;
}

export interface KnowledgeEntry {
  id: string;
  sourceType: SourceType;
  originalUrl: string;
  author: string;
  rawText?: string;
  distilled: DistilledContent;
  createdAt: number;
  isFavorite: boolean;
  userNotes?: string;
}

export interface FilterState {
  searchQuery: string;
  minQualityScore: number;
  selectedTags: string[];
  sourceFilter: SourceType | 'all';
}

export interface Contradiction {
  item1_id: string;
  item2_id: string;
  description: string;
  evidence?: {
    kind: "stored_source_excerpt";
    source1: SourceEvidence;
    source2: SourceEvidence;
  };
}

export interface SourceEvidence {
  entryId: string;
  quote: string;
  start: number;
  end: number;
  excerptLength: number;
  sourceLength: number;
}

export interface ContradictionRecord {
  id: string;
  userId: string;
  item1Id: string;
  item2Id: string;
  description: string;
  createdAt: string;
}

export interface SourceBreakdown {
  twitter: number;
  blog: number;
  youtube: number;
  substack: number;
  other: number;
}

export interface TagCount {
  tag: string;
  count: number;
}

export interface QualityBands {
  high: number;
  medium: number;
  low: number;
}

export interface DashboardStats {
  totalEntries: number;
  favoriteEntries: number;
  contradictionCount: number;
  averageQualityScore: number;
  sourceBreakdown: SourceBreakdown;
  topTags: TagCount[];
  qualityBands: QualityBands;
}

export interface ContradictionInsightEntry {
  id: string;
  author: string;
  sourceType: SourceType;
  coreIdea: string;
}

export interface ContradictionInsight {
  id: string;
  description: string;
  createdAt: string;
  item1: ContradictionInsightEntry;
  item2: ContradictionInsightEntry;
}

export type ApiErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "RATE_LIMITED"
  | "VALIDATION_FAILED"
  | "BAD_REQUEST"
  | "CONFIG_ERROR"
  | "UPSTREAM_TIMEOUT"
  | "UPSTREAM_ERROR"
  | "INTERNAL_ERROR";

export interface ApiErrorResponse {
  error: string;
  code: ApiErrorCode;
  details?: unknown;
}

export interface ContradictionCoverage {
  totalEntries: number;
  analyzedEntries: number;
  totalPossiblePairs: number;
  candidatePairs: number;
  analyzedPairs: number;
  skippedPairs: number;
  failedPairs: number;
  completedBatches: number;
  failedBatches: number;
  complete: boolean;
  sourceUnavailablePairs?: number;
  rejectedEvidence?: number;
  excerptLimitedEntries?: number;
  candidateRule: "shared_normalized_tag";
  limits: { maxEntriesPerBatch: number; maxBatches: number; maxCandidatePairs: number };
}

export interface ContradictionAnalysis {
  contradictions: Contradiction[];
  coverage: ContradictionCoverage;
  /** Entries that reached a model batch; the review packet covers exactly these. */
  scheduledEntryIds: string[];
}

export type TensionVerdict = "open" | "confirmed" | "compatible" | "dismissed";

export interface Tension extends ContradictionInsight {
  verdict: TensionVerdict;
  reviewedAt: string | null;
  quotes: { item1: string; item2: string } | null;
}

export interface TensionLedger {
  tensions: Tension[];
  counts: Record<TensionVerdict, number>;
  /** Share of reviewed tensions the reader confirmed, or null before the first review. */
  precision: number | null;
}

export interface SemanticSearchResult {
  mode: "hybrid" | "lexical";
  results: { entry: KnowledgeEntry; matchedBy: ("keywords" | "meaning")[] }[];
}
