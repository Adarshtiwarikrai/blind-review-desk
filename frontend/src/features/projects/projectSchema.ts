import { z } from 'zod';

/** Limits of `projects.name` and the description, mirroring docs/SPEC.md section 3.3. */
export const projectName = z
  .string()
  .trim()
  .min(3, 'Enter at least 3 characters.')
  .max(80, 'Enter at most 80 characters.');

export const projectDescription = z.string().max(2000, 'Enter at most 2000 characters.');
