import type { Location } from 'react-router-dom';

/** Router state carried to the login page: where to return to after signing in. */
export interface LoginRedirectState {
  from: string;
  /**
   * Who was signed in when the session ended on that page; absent when nobody was (a link
   * opened while signed out). The page is only returned to by the same person.
   */
  userId?: number;
}

export function toLoginState(location: Location, userId?: number): LoginRedirectState {
  const from = `${location.pathname}${location.search}${location.hash}`;
  return userId === undefined ? { from } : { from, userId };
}

/**
 * The path to open after `userId` signed in. Only an in-app path is accepted, so a crafted
 * value can never send the user to another site. A page someone else was on when their session
 * ended is not opened for the next person to sign in at this browser: they start at the home
 * page instead (the API would refuse them the other person's page anyway; this spares them a
 * "not found" as the first thing they see).
 */
export function returnPath(state: unknown, userId?: number): string {
  if (typeof state !== 'object' || state === null || !('from' in state)) return '/';
  const { from } = state;
  if (typeof from !== 'string' || !from.startsWith('/') || from.startsWith('//')) return '/';
  const rememberedFor: unknown = 'userId' in state ? state.userId : undefined;
  if (userId !== undefined && typeof rememberedFor === 'number' && rememberedFor !== userId) {
    return '/';
  }
  return from;
}
