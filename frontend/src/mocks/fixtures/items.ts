import type { ImportBatch } from '../../api/types';
import { ACTIVE_PROJECT_ID } from './projects';

export interface MockBatch extends ImportBatch {
  project_id: number;
}

export interface MockItem {
  id: number;
  project_id: number;
  batch_id: number;
  external_id: string;
  prompt: string;
  response: string;
  model_label: string;
  metadata: Record<string, unknown>;
  priority: number;
  reviews_needed: number;
  slots_taken: number;
  submitted_count: number;
  status: 'open' | 'needs_adjudication' | 'resolved';
  disagreement: number | null;
  created_at: string;
}

export const MODEL_LABELS = ['atlas-1', 'borealis-2', 'cirrus-3'] as const;
export const SEED_ITEM_COUNT = 60;
const SEED_BATCH_ID = 1;

export function seedBatches(): MockBatch[] {
  return [
    {
      id: SEED_BATCH_ID,
      project_id: ACTIVE_PROJECT_ID,
      filename: 'summaries-seed.jsonl',
      total_lines: SEED_ITEM_COUNT,
      accepted: SEED_ITEM_COUNT,
      rejected: 0,
      uploaded_by: { id: 2, display_name: 'Olivia Owner' },
      created_at: '2026-01-05T14:10:00Z',
    },
  ];
}

/**
 * A small, deterministic stand-in for the backend seed: items of the active project spread over
 * three model labels and all three statuses.
 */
export function seedItems(): MockItem[] {
  return Array.from({ length: SEED_ITEM_COUNT }, (_, index): MockItem => {
    const number = index + 1;
    const contested = number % 10 === 0;
    const resolved = !contested && number % 3 === 0;
    return {
      id: number,
      project_id: ACTIVE_PROJECT_ID,
      batch_id: SEED_BATCH_ID,
      external_id: `sum-${String(number).padStart(4, '0')}`,
      prompt: `Summarise article ${number} in two sentences.`,
      response: `Summary of article ${number}.`,
      model_label: MODEL_LABELS[index % MODEL_LABELS.length] ?? MODEL_LABELS[0],
      metadata: {},
      priority: number % 7 === 0 ? 10 : 0,
      reviews_needed: 2,
      slots_taken: contested || resolved ? 2 : number % 2,
      submitted_count: contested || resolved ? 2 : 0,
      status: contested ? 'needs_adjudication' : resolved ? 'resolved' : 'open',
      disagreement: contested ? 0.4375 : resolved ? 0.0625 : null,
      created_at: '2026-01-05T14:10:00Z',
    };
  });
}
