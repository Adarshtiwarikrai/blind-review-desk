/**
 * Milestone 1 integration check: the pages against the answers of the REAL backend.
 *
 * Here the mock is overridden, request by request, with bodies captured from the FastAPI
 * service (and updated to docs/SPEC.md section 3.4.1 where the review changed the contract),
 * so the shapes the two tracks never exercised together stay pinned. Like every mocked answer,
 * these bodies are also validated against docs/openapi.json by `src/test/contract.ts`.
 */
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { signInAs } from '../mocks/fixtures/db';
import { ACTIVE_PROJECT_ID, DRAFT_PROJECT_ID } from '../mocks/fixtures/projects';
import { server } from '../mocks/server';
import { renderApp } from './utils';

const OWNER = 'olivia@kappa.test';

/** `{"items": [...]}`: how the backend wraps the unpaginated member and criteria lists. */
const itemList = <T,>(items: T[]) => ({ items });

const backendMembers = itemList([
  {
    user_id: 2,
    email: 'olivia@kappa.test',
    display_name: 'Olivia Owner',
    role: 'owner',
    added_at: '2026-12-23T21:48:33.390584Z',
  },
  {
    user_id: 4,
    email: 'rita@kappa.test',
    display_name: 'Rita Reviewer',
    role: 'reviewer',
    added_at: '2026-12-23T21:48:33.393757Z',
  },
]);

const backendCriteria = itemList([
  {
    id: 4,
    position: 2,
    key: 'verdict',
    title: 'Overall verdict',
    description: 'Would you publish this summary?',
    kind: 'nominal',
    scale_min: 0,
    scale_max: 2,
    labels: [
      { value: 0, label: 'Publish as is' },
      { value: 1, label: 'Needs edits' },
      { value: 2, label: 'Reject' },
    ],
    weight: 2.0,
    rationale_required: true,
  },
  {
    id: 1,
    position: 1,
    key: 'accuracy',
    title: 'Accuracy',
    description: 'Does the summary state only what the article says?',
    kind: 'ordinal',
    scale_min: 1,
    scale_max: 5,
    labels: [
      { value: 1, label: 'Poor' },
      { value: 5, label: 'Excellent' },
    ],
    weight: 1.0,
    rationale_required: false,
  },
]);

/** A row of `GET /items` as the backend sends it: `prompt_preview`, microsecond timestamps. */
const backendItemsPage = {
  items: [
    {
      id: 1,
      external_id: 'article-001-atlas-2',
      model_label: 'atlas-2',
      status: 'open',
      priority: 10,
      reviews_needed: 2,
      submitted_count: 0,
      disagreement: null,
      prompt_preview: 'Summarise this article in two sentences.',
      created_at: '2026-12-23T21:48:33.415544Z',
    },
  ],
  next_cursor: 'WzFd',
};

const backendHistoryPage = {
  items: [
    {
      id: 2,
      filename: 'ui-import.jsonl',
      total_lines: 20,
      accepted: 17,
      rejected: 3,
      uploaded_by: { id: 2, display_name: 'Olivia Owner' },
      created_at: '2026-12-23T21:56:40.040180Z',
    },
  ],
  next_cursor: null,
};

/** 422 of a strict import: the report at the top level PLUS the error envelope. */
const backendStrictRejection = {
  batch_id: null,
  total_lines: 20,
  accepted: 0,
  rejected: 3,
  errors: [
    { line: 5, field: '', issue: 'is not valid JSON' },
    { line: 10, field: 'prompt', issue: 'String should have at least 1 character' },
    { line: 15, field: 'external_id', issue: 'duplicate of line 1' },
  ],
  error: {
    code: 'validation_failed',
    message: '3 of 20 lines are invalid; nothing was imported.',
    details: [
      { field: 'lines.5', issue: 'is not valid JSON' },
      { field: 'lines.10.prompt', issue: 'String should have at least 1 character' },
      { field: 'lines.15.external_id', issue: 'duplicate of line 1' },
    ],
  },
};

const file = (text = '{"external_id":"a"}\n') =>
  new File([text], 'items.jsonl', { type: 'application/x-ndjson' });

async function uploadWith(response: () => Response) {
  server.use(http.post('*/api/v1/projects/:pid/imports', response));
  signInAs(OWNER);
  const view = renderApp(`/projects/${DRAFT_PROJECT_ID}/imports`);
  const form = await screen.findByRole('form', { name: 'Import items' });
  await view.user.upload(within(form).getByLabelText(/jsonl file/i), file());
  await view.user.click(within(form).getByRole('button', { name: 'Upload and import' }));
  return view;
}

function rejectedRows(): (string | null)[][] {
  const table = screen.getByRole('table', { name: 'Rejected lines' });
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    );
}

describe('pages against real backend responses', () => {
  it('lists members from the `{items}` wrapper the backend sends', async () => {
    server.use(http.get('*/api/v1/projects/:pid/members', () => HttpResponse.json(backendMembers)));
    signInAs(OWNER);
    renderApp(`/projects/${ACTIVE_PROJECT_ID}/members`);

    const table = await screen.findByRole('table', { name: 'Project members' });
    expect(within(table).getByRole('rowheader', { name: /Rita Reviewer/ })).toBeInTheDocument();
    expect(within(table).getAllByRole('row')).toHaveLength(3);
  });

  it('shows the rubric from the `{items}` wrapper, ordered by position', async () => {
    server.use(
      http.get('*/api/v1/projects/:pid/criteria', () => HttpResponse.json(backendCriteria)),
    );
    signInAs(OWNER);
    renderApp(`/projects/${ACTIVE_PROJECT_ID}/rubric`);

    await screen.findByRole('heading', { level: 3, name: /Accuracy/ });
    const titles = screen
      .getAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent);
    expect(titles).toEqual(['1. Accuracy', '2. Overall verdict']);
    expect(screen.getByText(/Needs edits/)).toBeInTheDocument();
  });

  it('renders item rows that carry `prompt_preview` and offers the next page', async () => {
    server.use(http.get('*/api/v1/projects/:pid/items', () => HttpResponse.json(backendItemsPage)));
    signInAs(OWNER);
    renderApp(`/projects/${ACTIVE_PROJECT_ID}/items`);

    expect(await screen.findByText('article-001-atlas-2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /load more/i })).toBeInTheDocument();
  });

  it('lists import history rows that carry `uploaded_by`', async () => {
    server.use(
      http.get('*/api/v1/projects/:pid/imports', () => HttpResponse.json(backendHistoryPage)),
    );
    signInAs(OWNER);
    renderApp(`/projects/${ACTIVE_PROJECT_ID}/imports`);

    expect(await screen.findByText('ui-import.jsonl')).toBeInTheDocument();
  });

  it('reads the line report out of a strict 422 that also carries the error envelope', async () => {
    await uploadWith(() => HttpResponse.json(backendStrictRejection, { status: 422 }));

    expect(
      await screen.findByText(/nothing was imported: 3 lines of 20 are invalid/i),
    ).toBeVisible();
    expect(rejectedRows().map(([line, , issue]) => [line, issue])).toEqual([
      ['5', 'is not valid JSON'],
      ['10', 'String should have at least 1 character'],
      ['15', 'duplicate of line 1'],
    ]);
    // The envelope's message is not shown as a second, generic failure.
    expect(screen.queryByText(/the file was not imported/i)).not.toBeInTheDocument();
  });

  it('shows the backend message for 413 `too_many_lines`, which says what to do', async () => {
    await uploadWith(() =>
      HttpResponse.json(
        {
          error: {
            code: 'too_many_lines',
            message: 'The file has more than 5000 lines. Split it into smaller files.',
            details: [],
          },
        },
        { status: 413 },
      ),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The file was not imported. The file has more than 5000 lines. Split it into smaller files.',
    );
  });

  it('shows the message of 400 `invalid_encoding`, a code the mock never sends', async () => {
    await uploadWith(() =>
      HttpResponse.json(
        {
          error: { code: 'invalid_encoding', message: 'The file is not valid UTF-8.', details: [] },
        },
        { status: 400 },
      ),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('The file is not valid UTF-8.');
  });

  it('labels a line the backend rejects as a whole (`field: ""`) as "Whole line"', async () => {
    await uploadWith(() => HttpResponse.json(backendStrictRejection, { status: 422 }));
    await screen.findByRole('table', { name: 'Rejected lines' });

    expect(rejectedRows()[0]).toEqual(['5', 'Whole line', 'is not valid JSON']);
  });

  it('says why a file without lines was refused instead of "Some fields are invalid."', async () => {
    await uploadWith(() =>
      HttpResponse.json(
        {
          error: {
            code: 'validation_failed',
            message: 'Some fields are invalid.',
            details: [{ field: 'file', issue: 'the file has no lines' }],
          },
        },
        { status: 422 },
      ),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The file was not imported. The file has no lines.',
    );
  });

  it('words the transport-level size cap as the file limit it is to the user', async () => {
    await uploadWith(() =>
      HttpResponse.json(
        {
          error: {
            code: 'payload_too_large',
            message: 'The request body is too large.',
            details: [],
          },
        },
        { status: 413 },
      ),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The file was not imported. The file is larger than 5 MB. Split it into smaller files.',
    );
  });
});
