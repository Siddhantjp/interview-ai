# Approaching a System Design Problem

## What a system design interview tests

System design questions are open-ended ("design a URL shortener", "design a news feed"). The interviewer is assessing how you structure ambiguity, reason about trade-offs, and communicate, not whether you reproduce a known architecture. There is no single correct answer; there are better and worse justified ones.

## A reliable structure

### 1. Clarify requirements

Ask before designing. Separate:

- **Functional requirements**: what the system must do (create a short link, redirect, view statistics).
- **Non-functional requirements**: availability, latency, consistency, durability, scale, security, cost.
- **Out of scope**: state what you are deliberately not covering.

Confirm the numbers: users, requests per second, read-to-write ratio, data size, growth.

### 2. Estimate scale

Back-of-the-envelope estimates guide the design. For example, 100 million writes a month is roughly 40 writes per second on average; reads at a 100:1 ratio would be about 4,000 per second, with peaks maybe several times higher. Storage is items multiplied by size multiplied by retention. Round aggressively; the goal is the order of magnitude, which tells you whether one database is enough or sharding is needed.

### 3. Define the API and data model

Sketch the main operations and the entities with their key fields and relationships. Choose the storage type from the access pattern: relational for structured data with joins and transactions, key-value for simple lookups at huge scale, document stores for flexible nested records, wide-column stores for large write volumes, search engines for full-text queries.

### 4. Draw a simple high-level design

Start with the simplest working design: clients, load balancer, application servers, database. Walk one request through it. Only then add components that the requirements justify.

### 5. Deep dive on bottlenecks

Pick the hardest parts and go deeper: how to generate unique identifiers, how to scale reads, how to keep data consistent, how to handle hot keys.

### 6. Discuss trade-offs and failure

State what you gave up. Describe what happens when a component fails and how the system recovers.

## Core building blocks and when to use them

- **Load balancer**: spreads traffic over stateless servers and removes unhealthy ones.
- **Cache**: stores frequent reads in memory to reduce latency and database load. Decide the invalidation strategy (time-to-live, write-through, write-behind or explicit invalidation) and accept staleness where it is tolerable.
- **Content delivery network (CDN)**: serves static or cacheable content close to users.
- **Database replication**: copies data to replicas for read scaling and availability; asynchronous replicas can lag behind the primary.
- **Sharding (partitioning)**: splits data across nodes to scale writes and storage. The shard key must spread load evenly and match common queries; resharding is costly, and cross-shard queries and transactions are hard.
- **Message queue**: decouples producers from consumers, absorbs bursts and enables retries. Consumers should be idempotent because delivery is often at-least-once.
- **Rate limiting**: protects services from abuse and overload.

## Consistency, availability and partitions

In a distributed system, network partitions will happen. During a partition, a system must choose between consistency (refusing some requests so all nodes agree) and availability (answering, possibly with stale data). Many systems choose eventual consistency for non-critical data and strong consistency for things such as payments. Say which parts of your design need which, and why.

## Scaling stages

Start with a single server and a database. Scale vertically while it is cheap, then add stateless application servers behind a load balancer, add caching and read replicas, and only then shard or split into services. Premature complexity is a design flaw: justify each addition with a measured or estimated need.

## Reliability

- Remove single points of failure.
- Use timeouts, retries with exponential backoff and jitter, and circuit breakers so that one slow dependency does not take down callers.
- Make operations idempotent so retries are safe.
- Monitor with metrics, logs and traces, and define service-level objectives with alerting.

## Common mistakes

- Jumping to a complex architecture without requirements.
- Naming technologies without explaining why.
- Ignoring failure modes, data growth and hot spots.
- Not driving the conversation or not listening to hints.
