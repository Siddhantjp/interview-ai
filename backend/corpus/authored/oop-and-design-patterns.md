# Object-Oriented Programming and Design Patterns

## Core ideas

- **Encapsulation**: bundle data with the operations on it and hide internal state behind a small public interface, so that internals can change without breaking callers.
- **Abstraction**: expose what something does, not how. Depend on interfaces rather than concrete classes.
- **Inheritance**: a class reuses and specialises another. It models an "is-a" relationship but creates tight coupling.
- **Polymorphism**: different types respond to the same call in their own way, so callers can work with the abstraction.

### Composition over inheritance

Inheritance hierarchies become rigid and hard to change. Composition, where an object holds and delegates to other objects, is more flexible: behaviour can be swapped at runtime and combined without a deep class tree. Use inheritance for genuine "is-a" relationships where the subtype can always stand in for its parent.

## SOLID principles

- **Single responsibility**: a class should have one reason to change.
- **Open/closed**: open for extension, closed for modification; add behaviour by adding code rather than editing stable code.
- **Liskov substitution**: instances of a subtype must be usable wherever the parent type is expected without surprising callers. A square that cannot be resized independently should not subclass a rectangle that promises to.
- **Interface segregation**: prefer small, focused interfaces so clients do not depend on methods they do not use.
- **Dependency inversion**: high-level code should depend on abstractions, and details should depend on them too. Dependency injection supplies the concrete implementation from outside, which makes code easier to test.

These are guidelines for managing change, not rules to apply mechanically.

## Coupling and cohesion

Aim for high cohesion (a module's parts belong together) and low coupling (modules depend on each other as little as possible and through stable interfaces).

## Design patterns

Patterns are named solutions to recurring design problems. Knowing the problem each solves matters more than memorising structure.

### Creational

- **Factory method / abstract factory**: create objects without hard-coding the concrete class, so the choice can vary.
- **Builder**: construct complex objects step by step, avoiding constructors with many parameters.
- **Singleton**: one instance with global access. Often overused: it hides dependencies and complicates testing; prefer passing a single instance explicitly.

### Structural

- **Adapter**: wraps an incompatible interface so it can be used where another is expected.
- **Decorator**: adds behaviour to an object dynamically by wrapping it, as an alternative to subclassing.
- **Facade**: offers a simple interface over a complex subsystem.
- **Proxy**: a stand-in controlling access (lazy loading, caching, access control).

### Behavioural

- **Strategy**: encapsulates interchangeable algorithms behind one interface, selected at runtime.
- **Observer**: subjects notify subscribers of changes, decoupling producers from consumers.
- **Command**: represents a request as an object so it can be queued, logged or undone.
- **State**: an object changes behaviour when its internal state changes.
- **Template method**: a base class defines the skeleton of an algorithm and subclasses fill in steps.
- **Iterator**: traverses a collection without exposing its structure.

### Architectural patterns

Layered architecture separates presentation, business logic and data access. **Model-View-Controller** separates data, display and input handling. The **repository** pattern hides persistence behind a collection-like interface. **Dependency injection containers** assemble objects. **Event-driven** designs communicate by publishing events; **CQRS** separates read and write models.

## Anti-patterns and smells

- **God object**: a class that knows or does too much.
- **Shotgun surgery**: one change requires edits in many places.
- **Premature abstraction**: interfaces and layers built before a second use exists.
- **Anemic domain model**: objects that hold only data with logic elsewhere.
- **Tight coupling to frameworks** or global state.

## Refactoring

Refactoring changes structure without changing behaviour, in small steps protected by tests. Common moves: extract function, rename, move behaviour to the class that owns the data, replace conditionals with polymorphism, and introduce a parameter object.

## Interview signals

A strong answer names the problem before the pattern, explains the trade-off (for example the extra indirection a pattern adds), and recognises when a simple function or a plain data structure is the better design.
