'use strict';

/**
 * System design prompts. Each one carries what a good answer contains, so feedback is about THIS problem:
 *   profile    - properties of the workload that the diagram checks react to
 *   required   - component types a sound design almost certainly needs, and why
 *   rubric     - problem-specific points per rubric area (judged against the candidate's own words)
 *   followups  - what a panel would probe next
 */

const TYPES = ['client', 'cdn', 'load_balancer', 'api_gateway', 'service', 'worker', 'database_sql', 'database_nosql', 'cache', 'queue', 'object_store', 'search_index', 'external'];

const prompts = [
  {
    slug: 'url-shortener', title: 'Design a URL shortener', difficulty: 'easy',
    statement: 'Design a service like bit.ly. Users submit a long URL and get a short link; anyone opening the short link is redirected to the original. Links can optionally expire, and owners can see how many times a link was opened.',
    scale: ['100 million new links per month', 'Reads outnumber writes about 100 to 1', 'Redirects must feel instant (under 100 ms at the 99th percentile)'],
    profile: { read_heavy: true, write_heavy: false, realtime: false, media: false, async: true, search: false, strong_consistency: false, global: true },
    required: [
      { type: 'load_balancer', why: 'spreads redirect traffic over several stateless servers' },
      { type: 'cache', why: 'the same hot links are read over and over, so most redirects should never touch the database' },
      { type: 'database_sql', alt: ['database_nosql'], why: 'a durable store mapping short codes to long URLs' },
    ],
    rubric: {
      requirements: ['Clarifies custom aliases, expiry, whether links can be edited or deleted, and what the analytics need to show', 'States what is out of scope (for example user accounts or spam detection)'],
      estimation: ['Converts 100 million per month into writes per second (roughly 40) and reads per second (roughly 4,000 average, higher at peak)', 'Estimates storage over several years (hundreds of bytes per link times billions of links)'],
      api_data: ['Defines a create endpoint and a redirect endpoint, with a sensible choice of 301 or 302 and the trade-off (302 keeps analytics accurate)', 'Defines the data model: short code as the key, long URL, creation time, expiry, owner'],
      architecture: ['Explains how short codes are generated without collisions (counter or ID service encoded in base62, or hashing with collision handling)', 'Puts a cache in front of the store for redirects', 'Keeps application servers stateless behind a load balancer'],
      scaling: ['Describes how the store scales for reads (replicas, cache) and writes (partitioning by short code)', 'Handles hot links and a cache stampede'],
      reliability: ['Explains what happens if the cache, a server or the database fails', 'Describes how click counting avoids slowing or breaking redirects (asynchronous, can tolerate small loss)'],
      tradeoffs: ['Compares at least two ways to generate codes (random with checks, hash, counter) and chooses with reasons', 'Discusses consistency: a new link must work immediately, but click counts can lag'],
    },
    followups: ['How do you guarantee two servers never hand out the same short code?', 'A single link goes viral. What breaks first and how do you protect the database?', 'How would you support custom aliases without breaking the generated ones?'],
  },
  {
    slug: 'rate-limiter', title: 'Design an API rate limiter', difficulty: 'medium',
    statement: 'Design a rate limiting service that protects an API from abusive or buggy clients. Each API key has a limit (for example 100 requests per minute) and the service must reject or delay requests over the limit. It must work across many API servers.',
    scale: ['50,000 requests per second across the fleet', 'Millions of distinct API keys', 'The limiter must add under 5 ms to a request'],
    profile: { read_heavy: false, write_heavy: true, realtime: true, media: false, async: false, search: false, strong_consistency: false, global: true },
    required: [
      { type: 'cache', alt: ['database_nosql'], why: 'counters must live in a fast shared in-memory store so every API server sees the same count' },
      { type: 'load_balancer', why: 'the API fleet is horizontal, so traffic is spread over many servers' },
    ],
    rubric: {
      requirements: ['Clarifies what is limited (per key, per IP, per endpoint), the rule format and the behaviour when over the limit (reject with 429, queue or delay)', 'Decides whether limits must be exact or approximate'],
      estimation: ['Estimates counters and memory: keys times bytes per counter', 'Estimates the extra latency budget and the load on the counter store'],
      api_data: ['Defines the decision interface (allow or deny, remaining quota, retry-after) and the response headers', 'Describes what is stored per key (counter, window start or token bucket state) and how rules are configured'],
      architecture: ['Chooses and explains an algorithm: token bucket, leaky bucket, fixed window, sliding window log or sliding window counter', 'Places the limiter sensibly (gateway or middleware) with a shared fast store'],
      scaling: ['Shards counters by key across the store', 'Avoids a single hot key or a single store being the bottleneck'],
      reliability: ['Decides fail-open versus fail-closed when the counter store is down, and justifies it', 'Handles race conditions on concurrent updates (atomic increment or script)'],
      tradeoffs: ['Compares algorithms on accuracy, memory and burst handling (fixed window allows double bursts at window edges)', 'Discusses local approximate counters versus a central exact one'],
    },
    followups: ['Two API servers handle requests for the same key at the same moment. How do you avoid counting wrongly?', 'The Redis cluster becomes unreachable. Do you let traffic through? Why?', 'How would you allow short bursts but still enforce an average rate?'],
  },
  {
    slug: 'chat-app', title: 'Design a chat application', difficulty: 'medium',
    statement: 'Design a messaging service like WhatsApp or Slack. Users send one-to-one and group messages in real time, see delivery status, and can read history from any device. Users who are offline receive their messages when they return.',
    scale: ['50 million daily active users', 'About 20 billion messages per day', 'Groups of up to 500 people', 'Messages should arrive in under a second when both sides are online'],
    profile: { read_heavy: false, write_heavy: true, realtime: true, media: true, async: true, search: false, strong_consistency: false, global: true },
    required: [
      { type: 'load_balancer', why: 'connections are spread over many gateway servers' },
      { type: 'queue', why: 'messages are fanned out to recipients and offline users asynchronously through a broker or log' },
      { type: 'database_nosql', alt: ['database_sql'], why: 'message history is an enormous append-heavy dataset that needs horizontal partitioning' },
      { type: 'object_store', why: 'images and files are stored outside the message database' },
    ],
    rubric: {
      requirements: ['Clarifies one-to-one versus group chat, delivery and read receipts, media support, history retention and multi-device sync', 'States what is out of scope (for example end-to-end encryption details or voice calls)'],
      estimation: ['Works out messages per second (about 230,000 average) and connection counts', 'Estimates daily and yearly storage, including media'],
      api_data: ['Describes the real-time channel (WebSocket or long polling) and the history API', 'Defines message, conversation and membership data, with a key that keeps one conversation together for fast history reads'],
      architecture: ['Explains how a message reaches an online recipient connected to a different server (routing through a broker or a presence and session service)', 'Explains offline delivery: store, then push or sync on reconnect', 'Explains group fan-out'],
      scaling: ['Partitions message storage (for example by conversation) and scales the connection gateways horizontally', 'Handles very large groups without fanning out one write per member synchronously'],
      reliability: ['Guarantees no lost messages (persist before acknowledging, retries) and handles duplicates with message ids', 'Keeps ordering within a conversation (sequence numbers per conversation)'],
      tradeoffs: ['Compares push (fan-out on write) and pull for groups', 'Discusses at-least-once delivery with idempotent clients versus exactly-once'],
    },
    followups: ['A user is on a phone and a laptop. How do both stay in sync and how do you order messages?', 'A gateway server crashes with 100,000 connections open. What happens to them?', 'How do you show "online" without overloading the system?'],
  },
  {
    slug: 'news-feed', title: 'Design a social media news feed', difficulty: 'medium',
    statement: 'Design the home feed of a social network. Users follow other users, post short updates with optional images, and see a feed of recent posts from the people they follow, newest and most relevant first.',
    scale: ['300 million daily active users', 'Each user follows 200 people on average, a few follow millions', 'Feed loads must take under 300 ms', 'Reads outnumber posts by about 1000 to 1'],
    profile: { read_heavy: true, write_heavy: false, realtime: false, media: true, async: true, search: false, strong_consistency: false, global: true },
    required: [
      { type: 'cache', why: 'precomputed feeds are served from memory' },
      { type: 'queue', why: 'a new post is fanned out to followers asynchronously' },
      { type: 'worker', why: 'fan-out workers build and update follower feeds in the background' },
      { type: 'object_store', why: 'images are stored outside the database' },
      { type: 'cdn', why: 'media is served from the edge' },
    ],
    rubric: {
      requirements: ['Clarifies ranking (chronological or relevance), media, how fresh the feed must be and how many items are shown', 'States out-of-scope items (for example ads or the recommendation model itself)'],
      estimation: ['Estimates feed reads per second and post writes per second', 'Estimates feed storage per user and fan-out volume (posts times followers)'],
      api_data: ['Defines endpoints to post and to fetch a feed with pagination (cursor based)', 'Defines the data model: users, follows, posts, and a per-user feed list'],
      architecture: ['Explains fan-out on write for ordinary users and fan-out on read (or hybrid) for celebrities', 'Separates the post service, the feed service and the media path', 'Serves feeds from a cache of precomputed lists'],
      scaling: ['Shards posts and feeds (for example by user id)', 'Avoids writing millions of feed entries for one celebrity post'],
      reliability: ['Handles a lagging or failed fan-out worker (a feed that is a little stale is acceptable)', 'Handles cache loss by rebuilding feeds from the source of truth'],
      tradeoffs: ['Compares fan-out on write and on read: write amplification against read latency', 'Discusses eventual consistency of feeds'],
    },
    followups: ['A celebrity with 50 million followers posts. Walk through what happens.', 'A user follows someone new. How does their feed change right away?', 'How do you rank rather than just sort by time?'],
  },
  {
    slug: 'notification-service', title: 'Design a notification service', difficulty: 'medium',
    statement: 'Design a service that other teams use to send notifications to users by push, SMS and email. Callers send an event and a user; the service decides the channel from user preferences, formats the message from a template and delivers it reliably, without sending duplicates or spamming users.',
    scale: ['10 million notifications per hour at peak', 'Some are urgent (one-time passwords, delivery within seconds), others are bulk marketing', 'Third-party providers (SMS, email, push) are slow and sometimes fail'],
    profile: { read_heavy: false, write_heavy: true, realtime: false, media: false, async: true, search: false, strong_consistency: false, global: true },
    required: [
      { type: 'queue', why: 'accepting a request and delivering it are decoupled, and queues absorb bursts' },
      { type: 'worker', why: 'workers call the external providers and retry failures' },
      { type: 'external', why: 'the actual SMS, email and push providers' },
      { type: 'database_sql', alt: ['database_nosql'], why: 'user preferences, templates and delivery status are stored durably' },
    ],
    rubric: {
      requirements: ['Clarifies channels, priorities, user opt-out and quiet hours, and whether delivery status must be reported back', 'States what is out of scope (for example building the provider integrations from scratch)'],
      estimation: ['Converts 10 million per hour to messages per second and splits by channel', 'Estimates storage for delivery logs and the queue depth during a burst'],
      api_data: ['Defines the send API (user, event type, template data, idempotency key) and returns quickly with an id', 'Defines preferences, templates and a delivery record with status'],
      architecture: ['Separates urgent from bulk traffic using different queues or priorities', 'Shows the flow: accept, validate, resolve preferences, render, enqueue, send, record status', 'Keeps provider calls out of the request path'],
      scaling: ['Scales workers independently per channel and shards queues', 'Rate limits per provider and per user to protect them and avoid spamming'],
      reliability: ['Retries with exponential backoff and a dead-letter queue, and can fail over to another provider', 'Prevents duplicate sends with idempotency keys and tolerates at-least-once delivery'],
      tradeoffs: ['Discusses at-least-once versus at-most-once for notifications (a duplicate OTP is better than none)', 'Discusses ordering and freshness of delayed messages'],
    },
    followups: ['The SMS provider is down for ten minutes. What do users and callers experience?', 'A bug makes a caller send the same notification a thousand times. How do you protect users?', 'How would you add a new channel such as WhatsApp?'],
  },
  {
    slug: 'file-sync', title: 'Design a file storage and sync service', difficulty: 'hard',
    statement: 'Design a service like Dropbox or Google Drive. Users upload files from several devices, see changes appear on their other devices, share folders with others and recover earlier versions. Files range from a few kilobytes to several gigabytes.',
    scale: ['100 million users, 10 petabytes of stored data', 'Most files change rarely; large uploads must resume after interruption', 'Sync should reach other devices within seconds'],
    profile: { read_heavy: false, write_heavy: false, realtime: true, media: true, async: true, search: false, strong_consistency: true, global: true },
    required: [
      { type: 'object_store', why: 'file contents (in chunks) are stored in durable blob storage, not in a database' },
      { type: 'database_sql', alt: ['database_nosql'], why: 'file and folder metadata, versions and sharing need a consistent store' },
      { type: 'queue', why: 'change notifications to other devices and background work such as thumbnails or virus scans' },
      { type: 'load_balancer', why: 'the metadata and upload APIs scale horizontally' },
    ],
    rubric: {
      requirements: ['Clarifies sharing, version history, conflict handling and offline editing', 'Separates must-have behaviour (upload, sync, share) from extras (preview, search)'],
      estimation: ['Estimates storage growth and daily upload volume', 'Estimates metadata size versus content size and the bandwidth for sync'],
      api_data: ['Describes chunked and resumable upload and the metadata model (file, chunk list, version, folder tree, sharing)', 'Describes how a client asks for changes since its last sync (cursor)'],
      architecture: ['Splits files into chunks stored by hash, enabling deduplication and uploading only changed chunks', 'Separates the metadata service from block storage', 'Explains how other devices learn of a change (long poll, push or notification queue)'],
      scaling: ['Shards metadata by user or folder and stores chunks in a horizontally scalable blob store', 'Uses a CDN or edge for downloads of popular shared files'],
      reliability: ['Keeps data durable with replication across zones and verifies chunks with checksums', 'Handles interrupted uploads by resuming from the last confirmed chunk'],
      tradeoffs: ['Discusses strong consistency for metadata against availability', 'Discusses conflict resolution (last writer wins versus keeping both copies) and the cost of deduplication'],
    },
    followups: ['Two devices edit the same file offline and then reconnect. What does the user see?', 'A 5 GB upload loses its connection at 90 percent. What does the client do?', 'How do you delete a file when other files share some of its chunks?'],
  },
  {
    slug: 'web-crawler', title: 'Design a web crawler', difficulty: 'hard',
    statement: 'Design a distributed web crawler that downloads pages for a search engine. It starts from a set of seed URLs, follows links, avoids fetching the same page twice, respects robots.txt and politeness limits, and keeps its index of pages fresh.',
    scale: ['1 billion pages per month to fetch', 'Pages average 100 KB', 'Some sites are slow or hostile (endless links, huge pages)', 'Politeness: no more than one request per second per host'],
    profile: { read_heavy: false, write_heavy: true, realtime: false, media: false, async: true, search: false, strong_consistency: false, global: true },
    required: [
      { type: 'queue', why: 'a durable frontier of URLs to fetch, prioritised and partitioned by host' },
      { type: 'worker', why: 'fetcher workers download and parse pages in parallel' },
      { type: 'object_store', why: 'raw page content is stored in blob storage for later processing' },
      { type: 'database_nosql', alt: ['database_sql', 'cache'], why: 'a fast store to check whether a URL was already seen' },
    ],
    rubric: {
      requirements: ['Clarifies what is crawled (HTML only or other types), how fresh pages must be and how deep to go', 'States the politeness and legal constraints (robots.txt)'],
      estimation: ['Converts 1 billion pages per month to pages per second (about 400) and bandwidth', 'Estimates total storage of raw content and the size of the seen-URL set'],
      api_data: ['Describes the URL frontier, the seen set and the stored page record (URL hash, content location, fetch time)', 'Describes how parsed links are fed back into the frontier'],
      architecture: ['Describes the loop: frontier, fetchers, parser, link extractor, dedupe, back to frontier', 'Partitions the frontier by host so politeness is easy to enforce', 'Deduplicates URLs (normalisation, hashing, Bloom filter) and page content (content hash)'],
      scaling: ['Scales fetchers horizontally and shards the frontier and seen set by URL or host hash', 'Uses DNS caching and connection reuse to cut latency'],
      reliability: ['Handles slow, failing and trapping sites with timeouts, retry limits and depth or size limits (crawler traps)', 'Survives a worker crash without losing or repeating work (leases on queue items)'],
      tradeoffs: ['Discusses breadth-first against priority crawling, and freshness against cost for recrawling', 'Discusses the memory cost of an exact seen set against a Bloom filter that allows false positives'],
    },
    followups: ['A site generates infinite URLs (a calendar with a next-month link). How do you avoid being trapped?', 'How do you decide which pages to recrawl more often?', 'How do you stop 100 workers from hitting the same host at once?'],
  },
  {
    slug: 'ticket-booking', title: 'Design a ticket booking system', difficulty: 'hard',
    statement: 'Design the booking system for a popular events site. Users browse events, pick specific seats and pay. When a big concert goes on sale, hundreds of thousands of people try to buy the same few thousand seats at the same time. No seat may ever be sold twice.',
    scale: ['500,000 users arrive within a minute of a popular sale starting', '20,000 seats for the event', 'Browsing is read-heavy; booking is a tiny write path with strict correctness'],
    profile: { read_heavy: true, write_heavy: false, realtime: false, media: false, async: true, search: false, strong_consistency: true, global: false },
    required: [
      { type: 'database_sql', why: 'seat state needs transactions and strong consistency to prevent double selling' },
      { type: 'cache', why: 'event and seat-map reads are served from memory so the database is not overwhelmed' },
      { type: 'queue', why: 'a waiting room or request queue smooths the sudden spike' },
      { type: 'external', why: 'a payment provider handles the charge' },
    ],
    rubric: {
      requirements: ['Clarifies seat holds (how long a selected seat is reserved), refunds, and fairness during a spike', 'States what is out of scope (for example resale)'],
      estimation: ['Estimates peak requests per second during the spike and the very small number of successful bookings', 'Estimates the size of seat state and event data'],
      api_data: ['Defines search, seat map, hold seat, confirm payment endpoints, with idempotency for payment', 'Defines seat state (available, held with expiry, sold) and the booking record'],
      architecture: ['Prevents double booking with a transactional update or a conditional write (a seat can move to held only if available)', 'Implements time-limited holds that expire automatically', 'Separates the read-heavy browsing path from the strict booking path'],
      scaling: ['Handles the spike with a virtual waiting room, rate limiting or a queue in front of booking', 'Caches seat maps and shards or partitions by event'],
      reliability: ['Handles payment failure or timeout by releasing the hold or reconciling', 'Makes payment confirmation idempotent so a retry never double charges'],
      tradeoffs: ['Discusses pessimistic locking against optimistic concurrency for seats', 'Discusses fairness (queue order) against throughput'],
    },
    followups: ['Two people click the last seat at the same millisecond. Exactly what prevents a double sale?', 'A payment succeeds but your service crashes before recording it. What happens?', 'How do you stop bots from grabbing every seat?'],
  },
  {
    slug: 'ride-matching', title: 'Design a ride-hailing dispatch system', difficulty: 'hard',
    statement: 'Design the core of a ride-hailing service. Drivers continuously report their location; riders request a ride; the system must quickly match each rider with a nearby available driver, track the trip and show live positions to both.',
    scale: ['5 million drivers online, each sending a location every 4 seconds', '1 million ride requests per hour', 'Matching must complete within a few seconds'],
    profile: { read_heavy: false, write_heavy: true, realtime: true, media: false, async: true, search: true, strong_consistency: false, global: true },
    required: [
      { type: 'cache', alt: ['database_nosql'], why: 'live driver locations are updated constantly and queried by area, which suits an in-memory geospatial index' },
      { type: 'queue', why: 'location updates and trip events stream through a message log' },
      { type: 'database_sql', alt: ['database_nosql'], why: 'trips, users and payments need a durable store' },
      { type: 'load_balancer', why: 'the real-time gateways scale horizontally' },
    ],
    rubric: {
      requirements: ['Clarifies pooling, pricing, cancellation and how many drivers to offer a request to', 'States what is out of scope (for example routing and mapping details)'],
      estimation: ['Works out location updates per second (about 1.25 million) and storage if history is kept', 'Estimates ride requests per second and the number of candidate drivers examined per request'],
      api_data: ['Describes driver location updates, ride request and trip state endpoints, and the real-time channel to clients', 'Describes the trip state machine and what is stored in the durable store versus the live index'],
      architecture: ['Uses a geospatial index (geohash, quadtree or S2 cells) to find nearby drivers', 'Explains the matching flow, including offering to a driver and handling a decline or timeout', 'Separates the high-frequency location path from the durable trip path'],
      scaling: ['Partitions drivers by geographic cell or city so one region does not overload the system', 'Reduces update load (batching, adaptive update frequency)'],
      reliability: ['Handles a driver or rider app dropping off mid-trip', 'Avoids matching one driver to two riders (a conditional claim on driver state)'],
      tradeoffs: ['Discusses accuracy of locations against the cost of frequent writes', 'Discusses optimal global matching against fast greedy matching'],
    },
    followups: ['Two riders request at the same moment and the same driver is nearest to both. How is it decided?', 'A city hosts a stadium event and demand jumps tenfold. What happens to your index?', 'How would you give the rider a live ETA?'],
  },
];

const bySlug = new Map(prompts.map((p) => [p.slug, p]));

/** What a client may see: never the rubric points (they are what the answer is judged against). */
const publicView = (p) => ({ slug: p.slug, title: p.title, difficulty: p.difficulty, statement: p.statement, scale: p.scale });

module.exports = { TYPES, prompts, bySlug, publicView };
