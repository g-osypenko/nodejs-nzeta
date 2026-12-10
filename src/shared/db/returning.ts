/**
 * The one row an `INSERT … ON CONFLICT … DO UPDATE … RETURNING` always gives back. An empty result means the
 * statement or the schema is broken, never a business case: it is thrown as a plain Error (500 + log).
 */
export function returnedRow<T>(rows: readonly T[], what: string): T {
  const [row] = rows;
  if (row === undefined) throw new Error(`${what} returned no row`);
  return row;
}
