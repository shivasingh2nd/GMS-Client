import { QueryClient } from '@tanstack/query-core';
import { queryKeys } from './query-keys';

/** Soft deletes feed the trash list, so every mutation refreshes it. */
function trash(client: QueryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: queryKeys.trash.all });
}

/** Dashboard counts consumers and today's DACs. */
function dashboard(client: QueryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: queryKeys.dashboard.all });
}

/** Prefix-invalidate helpers used by mutations. */
export const invalidateAfter = {
  dac(client: QueryClient): Promise<void> {
    return Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.dacs.all }),
      client.invalidateQueries({ queryKey: queryKeys.consumers.all }),
      dashboard(client),
      trash(client),
    ]).then(() => undefined);
  },

  purchase(client: QueryClient): Promise<void> {
    return Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.purchases.all }),
      client.invalidateQueries({ queryKey: queryKeys.parties.all }),
      client.invalidateQueries({ queryKey: queryKeys.accounts.all }),
      client.invalidateQueries({ queryKey: queryKeys.entries.all }),
      trash(client),
    ]).then(() => undefined);
  },

  accountEntry(client: QueryClient): Promise<void> {
    return Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.entries.all }),
      client.invalidateQueries({ queryKey: queryKeys.parties.all }),
      client.invalidateQueries({ queryKey: queryKeys.accounts.all }),
      trash(client),
    ]).then(() => undefined);
  },

  party(client: QueryClient): Promise<void> {
    return Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.parties.all }),
      client.invalidateQueries({ queryKey: queryKeys.accounts.all }),
      trash(client),
    ]).then(() => undefined);
  },

  distributor(client: QueryClient): Promise<void> {
    return Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.distributors.all }),
      client.invalidateQueries({ queryKey: queryKeys.parties.all }),
      trash(client),
    ]).then(() => undefined);
  },

  item(client: QueryClient): Promise<void> {
    return Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.items.all }),
      trash(client),
    ]).then(() => undefined);
  },

  consumer(client: QueryClient): Promise<void> {
    return Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.consumers.all }),
      dashboard(client),
      trash(client),
    ]).then(() => undefined);
  },

  user(client: QueryClient): Promise<void> {
    return client.invalidateQueries({ queryKey: queryKeys.users.all });
  },
};
