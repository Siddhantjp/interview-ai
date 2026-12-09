# Database Fundamentals for Interviews

## Relational modelling

A relational database stores data in tables of rows and columns. A **primary key** uniquely identifies a row; a **foreign key** references a row in another table and lets the database enforce referential integrity. Relationships are one-to-one, one-to-many, or many-to-many (modelled with a join table).

### Normalisation

Normalisation removes redundancy so that each fact is stored once and updates cannot create contradictions.

- **First normal form**: values are atomic; no repeating groups.
- **Second normal form**: every non-key column depends on the whole key (matters for composite keys).
- **Third normal form**: non-key columns depend only on the key, not on other non-key columns.

Denormalisation deliberately duplicates data to make reads faster, at the cost of more complex writes and risk of inconsistency. It is a performance decision made after measurement.

## Transactions and ACID

A **transaction** groups operations so they succeed or fail together.

- **Atomicity**: all or nothing.
- **Consistency**: a transaction moves the database from one valid state to another, respecting constraints.
- **Isolation**: concurrent transactions do not interfere in ways the isolation level forbids.
- **Durability**: once committed, data survives crashes (typically through a write-ahead log).

### Isolation levels and anomalies

- **Dirty read**: reading uncommitted data of another transaction.
- **Non-repeatable read**: the same row read twice returns different values because another transaction committed a change.
- **Phantom read**: the same query returns different sets of rows because of inserts or deletes by another transaction.
- **Write skew**: two transactions read overlapping data and make non-conflicting writes that together violate a rule.

The SQL standard levels are read uncommitted, read committed, repeatable read and serializable; stronger levels prevent more anomalies but can reduce concurrency or cause transactions to be retried. Many systems default to read committed.

## Indexes

An index is an additional data structure that makes lookups faster at the cost of storage and slower writes.

- **B-tree indexes** support equality and range queries and ordering, and are the default in most relational databases.
- **Hash indexes** support equality only.
- **Composite indexes** cover multiple columns; the order matters because the index can be used for a leftmost prefix of the columns.
- **Covering indexes** contain all columns a query needs so that the table need not be read.
- **Partial indexes** cover only rows matching a condition.

An index is useful when a query is selective (returns a small fraction of the table). Functions applied to an indexed column in the `WHERE` clause usually prevent index use unless an expression index exists. Use the query plan (`EXPLAIN`) to see what the database actually does, and measure.

## Query performance

- Select only the columns needed.
- Avoid the **N+1 query problem**: loading a list and then issuing one query per item; fetch related data with a join or a batched query instead.
- Paginate with keyset pagination (`WHERE id > last_id ORDER BY id LIMIT n`) rather than large `OFFSET` values, which scan and discard rows.
- Understand join types (inner, left, right, full) and the difference between `WHERE` (filters rows before grouping) and `HAVING` (filters groups).

## Locking and concurrency control

Databases use either locks or **multi-version concurrency control (MVCC)**, in which readers see a consistent snapshot while writers create new row versions, so readers do not block writers. Application patterns include optimistic locking (a version number checked at update time) and pessimistic locking (`SELECT ... FOR UPDATE`).

## Replication and scaling

- **Replication** copies data to replicas for read scaling and failover. Asynchronous replication can serve stale reads; synchronous replication reduces data loss at the cost of latency.
- **Partitioning** splits a table by a key within one database; **sharding** spreads data across servers. The choice of key determines balance and which queries stay on a single node.
- **Caching** in front of the database reduces load but introduces invalidation concerns.

## SQL versus NoSQL

Choose by access patterns and guarantees, not fashion. Relational databases excel at structured data, joins, constraints and transactions. Document stores suit flexible, nested records read as a whole. Key-value stores give very fast simple lookups. Wide-column and log-structured stores handle high write volume. Graph databases make relationship traversal efficient. Many systems combine several.

## Schema changes in production

Make changes backwards compatible: add columns as nullable or with defaults, deploy code that works with both old and new schema, backfill in batches, then remove the old structure later. Avoid long locks on large tables.
