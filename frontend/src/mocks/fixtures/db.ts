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

function seed(): MockDb {
  return {
    users: seedUsers(),
    projects: seedProjects(),
    members: seedMembers(),
    criteria: seedCriteria(),
    batches: seedBatches(),
    items: seedItems(),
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
  Object.assign(db, seed());
}

/** Start a test already signed in, skipping the login form. */
export function signInAs(email: string): MockUser {
  const user = db.users.find((candidate) => candidate.email === email);
  if (!user) throw new Error(`No mock user with email ${email}`);
  setSession(user.id);
  return user;
}

export function nextId(): number {
  return db.nextId++;
}
