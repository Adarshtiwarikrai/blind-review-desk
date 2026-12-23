import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { db, signInAs } from '../../mocks/fixtures/db';
import { ACTIVE_PROJECT_ID, DRAFT_PROJECT_ID } from '../../mocks/fixtures/projects';
import { server } from '../../mocks/server';
import { expectNoAxeViolations, renderApp } from '../../test/utils';

const OWNER = 'olivia@kappa.test';
const IMPORT_URL = `/projects/${DRAFT_PROJECT_ID}/imports`;

const line = (id: string, overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    external_id: id,
    prompt: `Prompt ${id}`,
    response: `Response ${id}`,
    model_label: 'atlas-1',
    ...overrides,
  });

function jsonl(name: string, lines: string[]): File {
  return new File([`${lines.join('\n')}\n`], name, { type: 'application/x-ndjson' });
}

/** Five lines, two of them invalid: line 2 is not JSON, line 4 has no response. */
const mixedFile = () =>
  jsonl('replies.jsonl', [
    line('r-1'),
    '{not json',
    line('r-3'),
    line('r-4', { response: '' }),
    line('r-5'),
  ]);

const draftItems = () => db.items.filter((item) => item.project_id === DRAFT_PROJECT_ID);

function countUploads(): { count: number } {
  const uploads = { count: 0 };
  server.use(
    http.post('*/api/v1/projects/:pid/imports', () => {
      uploads.count += 1;
    }),
  );
  return uploads;
}

async function openImport(url = IMPORT_URL) {
  signInAs(OWNER);
  const view = renderApp(url);
  const form = await screen.findByRole('form', { name: 'Import items' });
  return { ...view, form, fileInput: within(form).getByLabelText(/jsonl file/i) };
}

describe('import', () => {
  it('rejects a file with invalid lines in strict mode and reports them by line number', async () => {
    const { user, form, fileInput, container } = await openImport();
    expect(within(form).getByRole('radio', { name: /reject the whole file/i })).toBeChecked();

    await user.upload(fileInput, mixedFile());
    expect(within(form).getByText(/selected: replies\.jsonl/i)).toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: 'Upload and import' }));

    const heading = await screen.findByRole('heading', {
      level: 3,
      name: 'Import result for replies.jsonl',
    });
    expect(heading).toHaveFocus();
    expect(screen.getByText(/nothing was imported: 2 lines of 5 are invalid/i)).toBeVisible();

    const table = screen.getByRole('table', { name: 'Rejected lines' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(
      rows.map((row) =>
        within(row)
          .getAllByRole('cell')
          .map((cell) => cell.textContent),
      ),
    ).toEqual([
      ['2', 'Whole line', 'is not valid JSON'],
      ['4', 'response', 'Must be between 1 and 20000 characters.'],
    ]);
    expect(draftItems()).toHaveLength(0);
    expect(await screen.findByText('Nothing imported yet')).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('imports the valid lines when invalid ones are skipped, from the keyboard', async () => {
    const { user, form, fileInput } = await openImport();

    await user.upload(fileInput, mixedFile());
    await user.tab();
    expect(within(form).getByRole('radio', { name: /reject the whole file/i })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(within(form).getByRole('radio', { name: /skip invalid lines/i })).toBeChecked();
    await user.keyboard('{Enter}');

    expect(
      await screen.findByText(/imported 3 lines of 5\. 2 lines were skipped\./i),
    ).toBeVisible();
    expect(
      within(screen.getByRole('table', { name: 'Rejected lines' })).getAllByRole('row'),
    ).toHaveLength(3);
    expect(draftItems().map((item) => item.external_id)).toEqual(['r-1', 'r-3', 'r-5']);
    expect(draftItems()[0]).toMatchObject({ reviews_needed: 2, status: 'open', priority: 0 });

    const history = await screen.findByRole('table', { name: 'Import history' });
    const entry = within(history).getByRole('row', { name: /replies\.jsonl/ });
    expect(
      within(entry)
        .getAllByRole('cell')
        .slice(0, 3)
        .map((cell) => cell.textContent),
    ).toEqual(['5', '3', '2']);
  });

  it('confirms a clean import and refreshes the item counts of the project', async () => {
    const { user, form, fileInput } = await openImport();

    await user.upload(fileInput, jsonl('clean.jsonl', [line('c-1'), line('c-2', { priority: 5 })]));
    await user.click(within(form).getByRole('button', { name: 'Upload and import' }));

    expect(await screen.findByText(/imported all 2 lines/i)).toBeVisible();
    expect(screen.queryByRole('table', { name: 'Rejected lines' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Overview' }));
    const stats = await screen.findByLabelText('Items by status');
    expect(within(stats).getByText('Open').nextElementSibling).toHaveTextContent('2');
  });

  it('reports duplicates of items that already exist in the project', async () => {
    const { user, form, fileInput } = await openImport(`/projects/${ACTIVE_PROJECT_ID}/imports`);

    await user.upload(fileInput, jsonl('again.jsonl', [line('sum-0001'), line('new-1')]));
    await user.click(within(form).getByRole('button', { name: 'Upload and import' }));

    const table = await screen.findByRole('table', { name: 'Rejected lines' });
    expect(
      within(table).getByRole('row', { name: /1 external_id already exists in this project/i }),
    ).toBeVisible();
  });

  it('says how many problems are not listed when the report is truncated', async () => {
    const { user, form, fileInput } = await openImport();
    const bad = Array.from({ length: 120 }, (_, index) => line(`x-${index}`, { model_label: '' }));

    await user.upload(fileInput, jsonl('many.jsonl', bad));
    await user.click(within(form).getByRole('button', { name: 'Upload and import' }));

    expect(
      await screen.findByText(
        /only the first 100 problems are listed; 120 lines were rejected in total/i,
      ),
    ).toBeVisible();
  });

  it('asks for a file before sending anything', async () => {
    const uploads = countUploads();
    const { user, form, fileInput } = await openImport();

    await user.click(within(form).getByRole('button', { name: 'Upload and import' }));

    expect(fileInput).toBeInvalid();
    expect(fileInput).toHaveAccessibleDescription(/choose a jsonl file to upload\./i);
    expect(fileInput).toHaveFocus();
    expect(uploads.count).toBe(0);
  });

  it('refuses a file over 5 MB without uploading it', async () => {
    const uploads = countUploads();
    const { user, form, fileInput } = await openImport();
    const tooLarge = new File(['x'.repeat(5 * 1024 * 1024 + 1)], 'huge.jsonl');

    await user.upload(fileInput, tooLarge);
    await user.click(within(form).getByRole('button', { name: 'Upload and import' }));

    expect(fileInput).toHaveAccessibleDescription(/this file is larger than 5 mb\./i);
    expect(uploads.count).toBe(0);
  });

  it('accepts a file dropped on the drop zone', async () => {
    const { user, form } = await openImport();

    fireEvent.drop(screen.getByTestId('import-drop-zone'), {
      dataTransfer: { files: [jsonl('dropped.jsonl', [line('d-1')])] },
    });
    expect(within(form).getByText(/selected: dropped\.jsonl/i)).toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: 'Upload and import' }));

    expect(await screen.findByText(/imported all 1 line\./i)).toBeVisible();
    expect(draftItems().map((item) => item.external_id)).toEqual(['d-1']);
  });

  it('explains a refusal from the server', async () => {
    server.use(
      http.post('*/api/v1/projects/:pid/imports', () =>
        HttpResponse.json(
          {
            error: {
              code: 'too_many_lines',
              message: 'The file has more than 5000 lines.',
              details: [],
            },
          },
          { status: 413 },
        ),
      ),
    );
    const { user, form, fileInput } = await openImport();

    await user.upload(fileInput, jsonl('long.jsonl', [line('l-1')]));
    await user.click(within(form).getByRole('button', { name: 'Upload and import' }));

    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'The file was not imported. The file has more than 5000 lines.',
    );
    expect(screen.queryByRole('heading', { name: /import result/i })).not.toBeInTheDocument();
  });
});

describe('import history', () => {
  it('lists earlier imports and loads more on demand', async () => {
    for (let index = 0; index < 30; index += 1) {
      db.batches.push({
        id: 200 + index,
        project_id: ACTIVE_PROJECT_ID,
        filename: `batch-${index}.jsonl`,
        total_lines: 10,
        accepted: 10,
        rejected: 0,
        uploaded_by: { id: 2, display_name: 'Olivia Owner' },
        created_at: '2026-02-01T10:00:00Z',
      });
    }
    const { user } = await openImport(`/projects/${ACTIVE_PROJECT_ID}/imports`);

    const history = await screen.findByRole('table', { name: 'Import history' });
    expect(within(history).getAllByRole('row')).toHaveLength(26);
    await user.click(screen.getByRole('button', { name: 'Load more' }));

    await waitFor(() => expect(within(history).getAllByRole('row')).toHaveLength(32));
    expect(within(history).getByRole('row', { name: /summaries-seed\.jsonl/ })).toBeVisible();
  });

  it('offers a retry when the history fails to load', async () => {
    server.use(
      http.get('*/api/v1/projects/:pid/imports', () => HttpResponse.error(), { once: true }),
    );
    const { user } = await openImport(`/projects/${ACTIVE_PROJECT_ID}/imports`);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load the import history');
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('table', { name: 'Import history' })).toBeInTheDocument();
  });

  it('is not available to reviewers', async () => {
    signInAs('rita@kappa.test');
    renderApp(`/projects/${ACTIVE_PROJECT_ID}/imports`);

    expect(
      await screen.findByText('Only owners of this project can use this section.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Import items' })).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('navigation', { name: 'Project' })).queryByRole('link', {
        name: 'Import',
      }),
    ).not.toBeInTheDocument();
  });
});
