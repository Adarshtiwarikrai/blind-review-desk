import { useState, type FormEvent } from 'react';

import { ITEM_STATUSES, type ItemFilters } from '../../../api/hooks/items';
import { Button } from '../../../components/Button';
import { Field } from '../../../components/Field';
import { Select, TextInput } from '../../../components/inputs';
import styles from './ItemFilterForm.module.css';
import { ITEM_STATUS_LABEL, hasFilters } from './itemFilters';

interface ItemFilterFormProps {
  /** The filters currently applied (from the URL). */
  filters: ItemFilters;
  onApply: (filters: ItemFilters) => void;
}

/**
 * Filters are applied on submit rather than on every keystroke: the result changes once, when
 * the user asks for it, which is predictable with a screen reader and costs one request.
 */
export function ItemFilterForm({ filters, onApply }: ItemFilterFormProps) {
  const [q, setQ] = useState(filters.q ?? '');
  const [modelLabel, setModelLabel] = useState(filters.model_label ?? '');
  const [status, setStatus] = useState<string>(filters.status ?? '');

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const chosen = ITEM_STATUSES.find((known) => known === status);
    onApply({
      ...(chosen && { status: chosen }),
      ...(modelLabel.trim() && { model_label: modelLabel.trim() }),
      ...(q.trim() && { q: q.trim() }),
    });
  }

  function clear() {
    setQ('');
    setModelLabel('');
    setStatus('');
    onApply({});
  }

  return (
    <form className={styles.form} role="search" aria-label="Filter items" onSubmit={onSubmit}>
      <Field label="External ID starts with">
        {(control) => (
          <TextInput
            {...control}
            type="search"
            autoComplete="off"
            value={q}
            onChange={(event) => setQ(event.target.value)}
          />
        )}
      </Field>
      <Field label="Model label">
        {(control) => (
          <TextInput
            {...control}
            autoComplete="off"
            value={modelLabel}
            onChange={(event) => setModelLabel(event.target.value)}
          />
        )}
      </Field>
      <Field label="Status">
        {(control) => (
          <Select {...control} value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">Any status</option>
            {ITEM_STATUSES.map((known) => (
              <option key={known} value={known}>
                {ITEM_STATUS_LABEL[known]}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className={styles.actions}>
        <Button type="submit" variant="primary">
          Apply filters
        </Button>
        {hasFilters(filters) && <Button onClick={clear}>Clear filters</Button>}
      </div>
    </form>
  );
}
