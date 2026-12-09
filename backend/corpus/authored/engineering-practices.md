# Engineering Practices: Testing, Code Review, Git and CI/CD

## Testing

### The test pyramid

A healthy test suite has many fast **unit tests** (one function or class in isolation), fewer **integration tests** (several components together, often with a real database), and a small number of **end-to-end tests** (the whole system through its user interface or public API). Higher levels are slower, more brittle and costlier to maintain, but they catch problems the lower levels cannot.

### What makes a good unit test

- It tests behaviour, not implementation details, so refactoring does not break it.
- It is fast, deterministic and independent of other tests and of execution order.
- It follows arrange, act, assert and has a name that states the scenario and expectation.
- A failing test points clearly to what broke.

### Test doubles

Use **stubs** to supply canned answers, **mocks** to verify that interactions happened, **fakes** for lightweight working implementations (an in-memory repository), and **spies** to record calls. Over-mocking couples tests to the implementation; prefer real collaborators when they are cheap and deterministic.

### Test-driven development

TDD works in a short cycle: write a failing test (red), write the simplest code to pass it (green), then improve the design while the tests stay green (refactor). Benefits include a design shaped by usage, a regression suite as a by-product and small steps. It is a design technique as much as a testing one.

### Flaky tests

Flaky tests pass and fail without code changes, usually because of timing, shared state, ordering, randomness, or external services. They erode trust, so fix or quarantine them quickly: remove sleeps in favour of waiting on conditions, control time and randomness, isolate data and avoid network calls in unit tests.

### Coverage

Code coverage shows what was executed, not what was verified. High coverage with weak assertions gives false confidence; use it to find untested areas rather than as a target.

## Code review

Reviews catch defects, spread knowledge and keep the code consistent. Good practice:

- Keep changes small and focused so they can be reviewed well.
- Authors explain the intent and how they tested the change.
- Reviewers check correctness, clarity, tests, error handling, security and performance, and distinguish required changes from suggestions.
- Comments are about the code, are specific, and explain why.
- Automate style and static checks so reviewers can focus on design.

## Git workflows

Git records history as commits on branches. Core ideas:

- A **branch** is a movable pointer to a commit; creating one is cheap.
- **Merge** joins histories and preserves them (a merge commit); **rebase** replays your commits on top of another branch to produce a linear history. Do not rebase commits that others have already pulled.
- **Trunk-based development** keeps branches short-lived and integrates to the main branch often, using feature flags to hide unfinished work. **Feature-branch workflows** and **Gitflow** use longer-lived branches and suit scheduled releases but increase merge pain.
- Write commits that do one thing with a message explaining why.
- To undo, use `git revert` for shared history (it adds a new commit) and reserve `reset` for local work.

## Continuous integration and delivery

**Continuous integration (CI)** means merging small changes frequently and verifying each automatically with a build and tests. **Continuous delivery** keeps the main branch always releasable; **continuous deployment** releases every passing change automatically.

A typical pipeline: build, run unit tests, static analysis and security scans, run integration tests, publish an artifact once, deploy to a test environment, then production. Principles: fast feedback (keep the pipeline quick), reproducible builds, building an artifact once and promoting the same artifact through environments, and keeping configuration separate from code.

### Safe releases

- **Blue-green deployment** runs two environments and switches traffic.
- **Canary releases** send a small share of traffic to the new version first and watch metrics.
- **Rolling updates** replace instances gradually.
- **Feature flags** decouple deployment from release and allow quick disabling.
- Make rollback easy and rehearse it; keep database migrations backwards compatible.

## Observability

Metrics (numbers over time), logs (events) and traces (a request's path across services) let you understand a running system. Alert on symptoms users feel (error rate, latency) rather than only on causes, and define service-level objectives to decide how much unreliability is acceptable.
