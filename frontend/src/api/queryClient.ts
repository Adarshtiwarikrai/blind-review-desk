import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';

import { isApiError } from './errors';
import { meQueryKey } from './hooks/auth';

interface QueryClientOptions {
  /** Tests turn retries off so a mocked failure surfaces at once. */
  retry?: boolean;
}

/**
 * The application's query client.
 *
 * A 401 from any request means the session ended (expired or revoked). It is handled in one
 * place: the cached user is cleared, which makes `RequireAuth` send the user to the login page
 * and back to where they were once they have signed in again.
 */
export function createQueryClient({ retry = true }: QueryClientOptions = {}): QueryClient {
  const onError = (error: unknown) => {
    if (isApiError(error) && error.status === 401) client.setQueryData(meQueryKey, null);
  };

  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        // A 4xx answer will not change on a second try; a 5xx or a network failure might.
        retry: (failureCount, error) =>
          retry &&
          failureCount < 1 &&
          !(isApiError(error) && error.status >= 400 && error.status < 500),
        refetchOnWindowFocus: false,
      },
    },
  });
  return client;
}
