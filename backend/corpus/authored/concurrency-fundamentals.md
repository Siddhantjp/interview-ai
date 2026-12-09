# Concurrency Fundamentals

## Concurrency versus parallelism

**Concurrency** is structuring a program so that multiple tasks can make progress in overlapping time periods. **Parallelism** is executing multiple tasks at the same instant on multiple cores. A single-core machine can be concurrent (by interleaving) but not parallel. Concurrency is about dealing with many things; parallelism is about doing many things at once.

## Processes, threads and event loops

- A **process** has its own memory space; processes communicate through explicit mechanisms such as pipes, sockets or shared memory.
- **Threads** share the memory of their process. This makes sharing data cheap and makes bugs likely.
- An **event loop** runs a single thread that dispatches events and callbacks. Work that would block (network, disk) is started asynchronously and resumed when it completes. It handles many connections cheaply but is blocked by CPU-heavy work in the loop.
- **Coroutines and async/await** express asynchronous code in a sequential style on top of an event loop or scheduler.

Choose by workload: I/O-bound work (waiting on networks) suits async or threads; CPU-bound work needs real parallelism (multiple processes, worker threads or native code).

## Race conditions

A **race condition** occurs when the result depends on the unpredictable timing of operations on shared state. The classic example is two threads each reading a counter, adding one and writing it back: both read 5 and both write 6, losing an update. Operations like "check then act" (check that a file does not exist, then create it) are racy unless made atomic.

## Synchronisation tools

- **Mutex (lock)**: only one thread holds it at a time; protects a critical section.
- **Read-write lock**: many readers or one writer.
- **Semaphore**: a counter limiting how many threads may proceed, useful for resource pools.
- **Condition variable**: lets a thread wait until a condition becomes true.
- **Atomic operations**: hardware-supported indivisible updates such as compare-and-swap.
- **Channels and queues**: pass messages between tasks instead of sharing memory ("share memory by communicating").

Keep critical sections small, always release locks (use try/finally or scoped locks), and avoid calling unknown code while holding a lock.

## Deadlock

A **deadlock** is a state where tasks wait for each other forever. It requires four conditions: mutual exclusion, hold and wait, no preemption, and circular wait. Break any one to prevent deadlocks. The most common technique is a **global lock ordering**: always acquire locks in the same order. Other options are timeouts on lock acquisition, acquiring all needed locks at once, or avoiding locks through immutable data and message passing.

Related problems: **livelock** (tasks keep reacting to each other without progress) and **starvation** (a task never gets the resource because others always win).

## Visibility and memory models

Without synchronisation, one thread may not see another thread's writes, and the compiler or CPU may reorder operations. Languages define a memory model stating which orderings are guaranteed (for example through locks, volatile or atomic variables, or happens-before relationships). Correct programs use synchronisation primitives rather than relying on observed behaviour.

## Thread safety and immutability

Code is **thread-safe** if it behaves correctly when used from multiple threads. The easiest way to achieve this is to avoid shared mutable state: use immutable objects, confine data to one thread, or copy data when passing it between threads.

## Async pitfalls

- Blocking calls inside an event loop stall every other task.
- Forgetting to await a task can lose errors and cause tasks to outlive their callers.
- Unbounded concurrency can exhaust memory or downstream services; limit it with a semaphore or worker pool.
- Cancellation and timeouts must be designed in so that abandoned work stops.

## Concurrency in databases

Databases give concurrent transactions isolation levels (read committed, repeatable read, serializable) that trade anomalies against throughput. Application-level patterns include optimistic concurrency (a version column checked on update) and pessimistic locking (`SELECT ... FOR UPDATE`). Idempotency keys make retried requests safe.

## Debugging concurrency problems

Concurrency bugs are timing dependent and often vanish when observed. Useful approaches: reproduce under stress or with injected delays, use race detectors and thread sanitisers, log with thread or task identifiers, and reduce shared state so that there is less to reason about.
