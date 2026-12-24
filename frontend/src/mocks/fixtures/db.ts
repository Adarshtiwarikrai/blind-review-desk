import { seedAssignments, type MockAssignment } from './assignments';
import { seedCriteria, type MockCriterion } from './criteria';
import { seedBatches, seedItems, type MockBatch, type MockItem } from './items';
import { seedMembers, seedProjects, type MockMember, type MockProject } from './projects';
import { seedUsers, type MockUser } from './users';

/**
 * In-memory state of the mock API. The handlers read and mutate it, so a flow such as
 * "create a project, then list projects" behaves as it does against the real backend.
 */
interface MockDb {
  users: MockUser[];
  projects: MockProject[];
  members: MockMember[];
  criteria: MockCriterion[];
  batches: MockBatch[];
  items: MockItem[];
  assignments: MockAssignment[];
  /**
   * Length of a lease in seconds, overriding the project's `lease_minutes`, so that an expiry
   * can be watched without waiting five minutes. `null` uses the project setting.
   */
  leaseSeconds: number | null;
  /** The signed-in user; stands in for the `kd_session` cookie. */
  sessionUserId: number | null;
  nextId: number;
}

const SESSION_KEY = 'kd_mock_session';

// The session survives a page reload in the browser, like a cookie would; the data does not.
function storedSession(): number | null {
  const raw = window.sessionStorage.getItem(SESSION_KEY);
  const id = raw === null ? NaN : Number(raw);
  return Number.isInteger(id) ? id : null;
}

const LEASE_KEY = 'kd_mock_lease_seconds';

/**
 * In the browser a short lease is asked for once, in the address (`?mock_lease_seconds=150`),
 * and then kept for the tab so it survives navigation and reloads. `0` or junk clears it.
 */
function storedLeaseSeconds(): number | null {
  const asked = new URLSearchParams(window.location.search).get('mock_lease_seconds');
  if (asked !== null) window.sessionStorage.setItem(LEASE_KEY, asked);
  const seconds = Number(window.sessionStorage.getItem(LEASE_KEY));
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

function seed(): MockDb {
  return {
    users: seedUsers(),
    projects: seedProjects(),
    members: seedMembers(),
    criteria: seedCriteria(),
    batches: seedBatches(),
    items: seedItems(),
    assignments: seedAssignments(),
    leaseSeconds: storedLeaseSeconds(),
    sessionUserId: storedSession(),
    nextId: 1000,
  };
}

export const db: MockDb = seed();

export function setSession(userId: number | null): void {
  db.sessionUserId = userId;
  if (userId === null) window.sessionStorage.removeItem(SESSION_KEY);
  else window.sessionStorage.setItem(SESSION_KEY, String(userId));
}

/** Back to the seed data and signed out. Tests call this after each test. */
export function resetDb(): void {
  window.sessionStorage.removeItem(SESSION_KEY);
  window.sessionStorage.removeItem(LEASE_KEY);
  Object.assign(db, seed());
}

/** Start a test already signed in, skipping the login form. */
export function signInAs(email: string): MockUser {
  const user = db.users.find((candidate) => candidate.email === email);
  if (!user) throw new Error(`No mock user with email ${email}`);
  setSession(user.id);
  return user;
}

/** Make every lease the mock hands out last `seconds`; `null` goes back to the project setting. */
export function setMockLeaseSeconds(seconds: number | null): void {
  db.leaseSeconds = seconds;
}

export function nextId(): number {
  return db.nextId++;
}
