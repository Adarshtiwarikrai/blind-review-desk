import type { User } from '../../api/types';

/** Every mock account signs in with this password. It exists only in the mock API. */
export const MOCK_PASSWORD = 'kappa-desk-demo';

export interface MockUser extends User {
  password: string;
  failed_logins: number;
  /** Epoch milliseconds, or `null` when the account is not locked. */
  locked_until: number | null;
}

function account(id: number, email: string, display_name: string, is_admin = false): MockUser {
  return {
    id,
    email,
    display_name,
    is_admin,
    password: MOCK_PASSWORD,
    failed_logins: 0,
    locked_until: null,
  };
}

/** Mirrors the shape of the backend seed: 1 admin, 2 owners, 6 reviewers, 1 adjudicator. */
export function seedUsers(): MockUser[] {
  return [
    account(1, 'admin@kappa.test', 'Ada Admin', true),
    account(2, 'olivia@kappa.test', 'Olivia Owner'),
    account(3, 'omar@kappa.test', 'Omar Owner'),
    account(4, 'rita@kappa.test', 'Rita Reviewer'),
    account(5, 'ravi@kappa.test', 'Ravi Reviewer'),
    account(6, 'rosa@kappa.test', 'Rosa Reviewer'),
    account(7, 'ruben@kappa.test', 'Ruben Reviewer'),
    account(8, 'ren@kappa.test', 'Ren Reviewer'),
    account(9, 'ria@kappa.test', 'Ria Reviewer'),
    account(10, 'adele@kappa.test', 'Adele Adjudicator'),
  ];
}
