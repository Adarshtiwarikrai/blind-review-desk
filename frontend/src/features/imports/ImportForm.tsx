import { useEffect, useId, useRef, useState, type DragEvent, type FormEvent } from 'react';

import {
  IMPORT_MAX_BYTES,
  IMPORT_MAX_LINES,
  useImportItems,
  type ImportMode,
} from '../../api/hooks/imports';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Field } from '../../components/Field';
import { Radio } from '../../components/inputs';
import styles from './ImportForm.module.css';
import { importFailureReason } from './importFailure';
import { ImportReportView } from './ImportReportView';

const EXAMPLE_LINE =
  '{"external_id": "q-001", "prompt": "…", "response": "…", "model_label": "model-a", "priority": 0, "metadata": {"source": "batch-7"}}';

const megabytes = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });

function formatSize(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${megabytes.format(bytes / (1024 * 1024))} MB`;
}

/** Problems that can be told without uploading; `null` when the file may be sent. */
function fileProblem(file: File | null): string | null {
  if (!file) return 'Choose a JSONL file to upload.';
  if (file.size === 0) return 'This file is empty.';
  if (file.size > IMPORT_MAX_BYTES) {
    return 'This file is larger than 5 MB. Split it into smaller files.';
  }
  return null;
}

interface ImportFormProps {
  projectId: number;
  archived: boolean;
}

export function ImportForm({ projectId, archived }: ImportFormProps) {
  const modeName = useId();
  const upload = useImportItems(projectId);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLHeadingElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<ImportMode>('strict');
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  // The report appears below the form: take keyboard and screen-reader users to it.
  const outcome = upload.data;
  useEffect(() => {
    if (outcome) resultRef.current?.focus();
  }, [outcome]);

  if (archived) {
    return <Alert tone="info">This project is archived. Items can no longer be imported.</Alert>;
  }

  function choose(next: File | null) {
    setFile(next);
    setFileError(null);
    upload.reset();
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    const dropped = event.dataTransfer.files[0];
    if (!dropped) return;
    // The native input cannot be given a file by script, so its own selection is cleared.
    if (inputRef.current) inputRef.current.value = '';
    choose(dropped);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = fileProblem(file);
    setFileError(problem);
    if (problem !== null || !file) {
      inputRef.current?.focus();
      return;
    }
    upload.mutate({ file, mode });
  }

  return (
    <div className={styles.wrapper}>
      <form className={styles.form} noValidate aria-label="Import items" onSubmit={onSubmit}>
        <div
          className={cx(styles.dropZone, dragging && styles.dragging)}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          data-testid="import-drop-zone"
        >
          <Field
            label="JSONL file"
            hint={`Choose a file or drop one here. Up to 5 MB and ${IMPORT_MAX_LINES.toLocaleString('en')} lines.`}
            error={fileError ?? undefined}
            required
          >
            {(control) => (
              <input
                {...control}
                ref={inputRef}
                className={styles.fileInput}
                type="file"
                accept=".jsonl,.ndjson,application/x-ndjson,application/jsonl"
                onChange={(event) => choose(event.target.files?.[0] ?? null)}
              />
            )}
          </Field>
          <p className={styles.selected} role="status">
            {file ? `Selected: ${file.name} (${formatSize(file.size)})` : 'No file selected.'}
          </p>
        </div>

        <fieldset className={styles.modes}>
          <legend className={styles.legend}>If some lines are invalid</legend>
          <Radio
            name={modeName}
            value="strict"
            checked={mode === 'strict'}
            onChange={() => setMode('strict')}
            label={
              <>
                <strong>Reject the whole file</strong> (strict). Nothing is imported until every
                line is valid.
              </>
            }
          />
          <Radio
            name={modeName}
            value="skip_invalid"
            checked={mode === 'skip_invalid'}
            onChange={() => setMode('skip_invalid')}
            label={
              <>
                <strong>Skip invalid lines</strong>. Valid lines are imported, the others are
                listed.
              </>
            }
          />
        </fieldset>

        <details className={styles.format}>
          <summary>File format</summary>
          <p>
            Each line is one JSON object with <code>external_id</code> (unique in the project, up to
            120 characters), <code>prompt</code> and <code>response</code> (up to 20,000 characters
            each) and <code>model_label</code> (up to 60 characters). Optional:{' '}
            <code>priority</code>, a whole number from -100 to 100, and <code>metadata</code>, an
            object of up to 2 KB.
          </p>
          <pre className={styles.example}>
            <code>{EXAMPLE_LINE}</code>
          </pre>
        </details>

        {upload.isError && (
          <Alert tone="error" role="alert">
            The file was not imported. {importFailureReason(upload.error)}
          </Alert>
        )}

        <div>
          <Button type="submit" variant="primary" loading={upload.isPending}>
            Upload and import
          </Button>
        </div>
      </form>

      {outcome && <ImportReportView ref={resultRef} outcome={outcome} filename={file?.name} />}
    </div>
  );
}
