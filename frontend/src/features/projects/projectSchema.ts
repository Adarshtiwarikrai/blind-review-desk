import { z } from 'zod';

/** Limits of `projects.name` and the description, mirroring docs/SPEC.md section 3.3. */
export const projectName = z
  .string()
  .trim()
  .min(3, 'Enter at least 3 characters.')
  .max(80, 'Enter at most 80 characters.');

export const projectDescription = z.string().max(2000, 'Enter at most 2000 characters.');

/**
 * Whether `value` has at most `places` decimals. The API stores these numbers as fixed-point
 * decimals and refuses more digits instead of rounding them silently; so does the form.
 */
export function hasAtMostDecimals(value: number, places: number): boolean {
  const scaled = value * 10 ** places;
  return Math.abs(scaled - Math.round(scaled)) < 1e-9;
}
