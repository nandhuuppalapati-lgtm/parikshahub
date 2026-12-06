// The smallest database surface the shared messaging code needs. Any service's Prisma client
// (and its transaction client) satisfies it, so outbox/inbox don't depend on one service's schema.
export interface SqlRunner {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<number>;
}

export interface TransactionalDb<Tx extends SqlRunner> {
  $transaction<R>(fn: (tx: Tx) => Promise<R>, options?: { timeout?: number; maxWait?: number }): Promise<R>;
}
