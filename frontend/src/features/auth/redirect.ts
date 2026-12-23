import type { Location } from 'react-router-dom';

/** Router state carried to the login page: where to return to after signing in. */
export interface LoginRedirectState {
  from: string;
}

export function toLoginState(location: Location): LoginRedirectState {
  return { from: `${location.pathname}${location.search}${location.hash}` };
}

/**
 * The path to open after login. Only an in-app path is accepted, so a crafted value can never
 * send the user to another site.
 */
export function returnPath(state: unknown): string {
  if (typeof state === 'object' && state !== null && 'from' in state) {
    const { from } = state;
    if (typeof from === 'string' && from.startsWith('/') && !from.startsWith('//')) return from;
  }
  return '/';
}
