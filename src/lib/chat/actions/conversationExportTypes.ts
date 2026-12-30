export interface ConversationArchive {
  schemaVersion?: number;
  exportedAt?: string;
  conversation?: Record<string, unknown> | null;
  messages?: unknown[];
  sessionParameters?: unknown;
  selectedModel?: unknown;
  agentRuns?: unknown[];
  agentRunEvents?: unknown[];
  agentApprovals?: unknown[];
  agentRunCheckpoints?: unknown[];
}

export interface PdfBlock {
  text: string;
  style: 'title' | 'heading' | 'meta' | 'body' | 'quote' | 'code';
}

export interface PdfDocumentInput {
  title: string;
  blocks: PdfBlock[];
}

export interface PdfLabels {
  untitled: string;
  user: string;
  assistant: string;
  thinking: string;
  tool: string;
  arguments: string;
  result: string;
  error: string;
  image: string;
}
