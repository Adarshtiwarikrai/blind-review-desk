import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { expectNoAxeViolations } from '../test/utils';
import { Field } from './Field';
import { TextInput } from './inputs';

describe('Field', () => {
  it('labels the control and describes it with the hint', async () => {
    const { container } = render(
      <Field label="Project name" hint="3 to 80 characters." required>
        {(control) => <TextInput {...control} />}
      </Field>,
    );

    const input = screen.getByRole('textbox', { name: /project name/i });
    expect(input).toHaveAccessibleDescription('3 to 80 characters.');
    expect(input).toBeRequired();
    expect(input).not.toBeInvalid();
    await expectNoAxeViolations(container);
  });

  it('marks the control invalid and adds the error to its description', () => {
    render(
      <Field label="Project name" hint="3 to 80 characters." error="Enter at least 3 characters.">
        {(control) => <TextInput {...control} />}
      </Field>,
    );

    const input = screen.getByRole('textbox', { name: 'Project name' });
    expect(input).toBeInvalid();
    expect(input).toHaveAccessibleDescription('3 to 80 characters. Enter at least 3 characters.');
  });
});
