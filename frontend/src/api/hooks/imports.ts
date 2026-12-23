import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';

import { api } from '../client';
import { isApiError } from '../errors';
import type { Page } from '../types';
import { itemKeys } from './items';
import { projectKeys } from './projects';

export type ImportMode = 'strict' | 'skip_invalid';

/** Limits of `POST /projects/{pid}/imports`, from docs/SPEC.md section 3.4. */
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const IMPORT_MAX_LINES = 5000;
export const IMPORT_MAX_LISTED_ERRORS = 100;

export interface ImportLineError {
  /** 1-based line number in the uploaded file. */
  line: number;
  field: string;
  issue: string;
}

/** Validation report of one upload. At most `IMPORT_MAX_LISTED_ERRORS` errors are listed. */
export interface ImportReport {
  /** `null` when nothing was stored (a file rejected in strict mode). */
  batch_id: number | null;
  total_lines: number;
  accepted: number;
  rejected: number;
  errors: ImportLineError[];
}

/** One entry of the import history. */
export interface ImportBatch {
  id: number;
  filename: string;
  total_lines: number;
  accepted: number;
  rejected: number;
  created_at: string;
}

export interface ImportOutcome {
  /** `false` when strict mode rejected the whole file; the report then says why. */
  stored: boolean;
  report: ImportReport;
}

export const importKeys = {
  list: (projectId: number) => ['projects', 'imports', projectId] as const,
};

function isImportReport(body: unknown): body is ImportReport {
  return (
    typeof body === 'object' &&
    body !== null &&
    'total_lines' in body &&
    'errors' in body &&
    Array.isArray(body.errors)
  );
}

/**
 * Upload a JSONL file. A file rejected in strict mode is an expected outcome, not a failure:
 * the API answers 422 with the same report body as a success, so it resolves with
 * `stored: false`. Everything else that is not 2xx rejects with `ApiError` as usual.
 */
async function uploadImport(
  projectId: number,
  file: File,
  mode: ImportMode,
): Promise<ImportOutcome> {
  const body = new FormData();
  body.append('file', file);
  try {
    const report = await api.post<ImportReport>(`/projects/${projectId}/imports`, body, {
      query: { mode },
    });
    return { stored: true, report };
  } catch (error) {
    if (isApiError(error) && error.status === 422 && isImportReport(error.body)) {
      return { stored: false, report: error.body };
    }
    throw error;
  }
}

export function useImportItems(projectId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ file, mode }: { file: File; mode: ImportMode }) =>
      uploadImport(projectId, file, mode),
    onSuccess: ({ stored }) => {
      if (!stored) return;
      // New items change the history, the item counts of the project and the items table.
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: importKeys.list(projectId) }),
        queryClient.invalidateQueries({ queryKey: projectKeys.detail(projectId) }),
        queryClient.invalidateQueries({ queryKey: itemKeys.all(projectId) }),
      ]);
    },
  });
}

/** Import history of a project, newest first, page by page. */
export function useImports(projectId: number) {
  return useInfiniteQuery({
    queryKey: importKeys.list(projectId),
    queryFn: ({ pageParam, signal }) =>
      api.get<Page<ImportBatch>>(`/projects/${projectId}/imports`, {
        query: { cursor: pageParam },
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.next_cursor,
  });
}
