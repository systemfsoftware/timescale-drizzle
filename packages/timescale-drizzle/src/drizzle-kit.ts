import type { PgTable } from 'drizzle-orm/pg-core'

export function hypertableTable<TTable extends PgTable>(hypertable: { unsafeUnbounded(): TTable }): TTable {
  if (typeof hypertable.unsafeUnbounded !== 'function') {
    throw new Error('hypertableTable() needs a hypertable declared from a Drizzle table')
  }
  return hypertable.unsafeUnbounded()
}
