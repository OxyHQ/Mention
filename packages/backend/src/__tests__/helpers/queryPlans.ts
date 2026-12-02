import { type SQL, sql } from 'drizzle-orm';
import { getDb } from '../../db/postgres';

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  Plans?: PlanNode[];
}

/**
 * The node types that read `posts` in `query`'s plan, with sequential scans
 * priced out: a `Seq Scan` among them means no index can serve the query at all,
 * however small the test table is.
 */
export async function scansOfPosts(query: SQL): Promise<string[]> {
  const rows = await getDb().transaction(async (tx) => {
    await tx.execute(sql`set local enable_seqscan = off`);
    return tx.execute<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>(
      sql`explain (format json) ${query}`,
    );
  });
  const found: string[] = [];
  const walk = (node: PlanNode): void => {
    if (node['Relation Name'] === 'posts') found.push(node['Node Type']);
    for (const child of node.Plans ?? []) walk(child);
  };
  walk(rows[0]['QUERY PLAN'][0].Plan);
  return found;
}
