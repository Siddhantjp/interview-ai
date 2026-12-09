# Design system: "The Instrument" (second edition, 2026-12-07)

> Second edition: the palette, the state vocabulary and the guarantees are unchanged. The typefaces, the page layout and the motion were rebuilt. Section 1 and the new sections 8 to 10 describe the current system; older notes that mention Instrument Serif, Geist, the sidebar or the Gauge are superseded.

InterviewAI measures how ready someone is for a role. The interface therefore behaves like a precision instrument: it shows readings, says how sure it is, and always points at the next action. This document gives the rules and the reasons for them, so new screens stay consistent.

## 1. Three voices: typography carries meaning

| Voice | Typeface | Used for | Why |
|---|---|---|---|
| Statement | **Clash Display** (Fontshare), 500–700, tight tracking | page titles, questions, verdicts, giant scores, section numbers | a wide grotesk with character: loud where the page makes its one point |
| Interface | **Satoshi** (Fontshare) | controls, body copy | geometric and very legible at 13–17 px |
| Measurement | **Martian Mono** (Google Fonts, width 87.5) | labels, metadata, anything the graph measured | measured facts look like readings; tabular figures never jitter |

`font-serif` is remapped to Clash Display so legacy markup cannot reintroduce a serif. No italics anywhere. Display sizes live in `index.css` (`.display-xl/lg/md/sm`); tracking is never tighter than −0.032em, or the letters touch.

## 2. One signal colour, plus a state vocabulary

- **Ink** (warm near-black, not blue-slate) for surfaces. **Volt** (`#BFCE63`, a muted sage-lime since 2026-12-08; it was a neon `#C8EC35`) is the only bright colour: evidence and the next action. Each screen has exactly one volt action, which applies Hick's law to colour.
- The skill-state vocabulary is the same on every screen (graph, report, legend):
  - **Proven** (volt): verified by an answer.
  - **Claimed** (gold): on the resume, not yet proven.
  - **Gap** (ember): needed by the role and missing or weak.
  - **Not measured** (mist, *dashed or hatched*): uncertainty is drawn as hatching rather than shown as a fake solid value.
- Legacy palette names (`slate`, `indigo`, `emerald`, `red`…) are re-pointed in `tailwind.config.js`, so older markup inherits the system. Their solid 500–700 shades all become the volt action colour.

## 3. Two kinds of space

- **Workspaces are ink.** Tests, the interview and the hub are dark so they hold your focus.
- **Documents are paper.** The readiness report is a printed-feeling document (`.paper`) with a masthead, numbered sections and a margin rail, because you read it, keep it and share it.

## 4. Structure follows the journey

- Navigation has three numbered groups (Prepare → Practise → Results) instead of twelve equal links. This applies Hick's law and Miller's chunking.
- **Prepare** is a checklist that fills in as you go (the goal-gradient effect). Its state is restored from the server at sign-in, so a returning user on a new device is never treated as new.
- **⌘K / Ctrl+K** opens a palette for experienced users, with actions ("Start a quick quiz") as well as pages. On the hub, number keys start a mode. In a test, 1–4 or A–D choose an option, Enter continues and Ctrl+Enter submits a written answer.

## 5. Show the mechanism, not a description

Each practice card animates the rule of its mode while hovered or focused (Norman's *visible conceptual model*; Krug's *don't make me think*):

- **Quiz:** each answer is marked the moment you give it.
- **Test / exam:** answers stay neutral and the verdict arrives all at once (sealed for the exam).
- **Adaptive:** difficulty steps toward your level while the uncertainty band narrows.
- **Review:** the Ebbinghaus forgetting curve. Each review restores recall, and recall then decays more slowly.
- **Code / design / interview:** code is typed and then tested; a system diagram assembles itself; panelists take turns with a voice meter.

The sign-in screen shows a live knowledge graph that probes its gaps and unknowns. That is literally how the product chooses your questions.

## 6. Motion rules

From Emil Kowalski's work on UI animation and Rauno Freiberg's *Invisible Details of Interaction Design*:

- **Easing:** use ease-out (`cubic-bezier(0.23, 1, 0.32, 1)`) for anything entering. Never use ease-in on UI.
- **Duration:** most motion takes under 300 ms. Only reveals take longer. Exits are faster than entrances, so leaving never makes the user wait.
- **Springs** for anything the pointer drives (the active-nav pill, the palette highlight, magnetic elements), so the motion can be interrupted mid-way.
- **Direction is meaningful.** The next question enters from the right and the previous one leaves to the left.
- **Count-ups render the final value first**, so it is correct for screen readers and tests, and then animate.
- **Reduced motion** (`prefers-reduced-motion`) disables all of it. The e2e suite runs with reduced motion, so its assertions and the contrast audit see settled screens.
- The peak-end rule guides where the effort goes. The first screen (sign-in) and the last one (results and report) get the richest motion.

## 7. Guarantees kept

- WCAG 2.1 AA contrast is checked in a real browser by `e2e/accessibility.spec.js`. Decorative text still has to pass: ink-500 is the faintest allowed on ink, and ink-600 the faintest on paper.
- No page scrolls sideways at phone width (`e2e/responsive.spec.js`).
- Pages are lazy-loaded, which brought the entry bundle down to about 90 kB gzipped.
- Nothing shows a clock. Assessments stay untimed.

## 8. Page anatomy (layout)

Every screen is built from `src/ui/page.jsx`, so you always know where to look:

- **No sidebar.** A slim fixed header (logo, scrambling breadcrumb, Jump to ⌘K, user, sign-out) hides on scroll-down. Navigation is a bottom **dock** that magnifies under the pointer (desktop), or four dock items plus a full-screen menu (phone).
- **12-column grid**, 1440 px max, with faint column guides drawn in the background.
- `Page`: index line `(03) RESULTS ───── meta` that draws itself → a giant `Title` assembling letter by letter (`|` breaks a line, `*word*` is volt) → lede in columns 1–5, the one action in columns 8–12.
- `Section`: a numbered label that sticks in columns 1–3 while the content (4–12) scrolls.
- Lists are editorial rows (big Clash Display titles, hairlines) rather than cards. Hovering floods a row with volt from the side the pointer entered.

## 9. Effects: settled, yet dashing

After the first pass felt overshot, the rule is now: **one confident move per moment, no light shows.**

- **No custom cursor**, no glows (no coloured box-shadows), no full-volt fills sweeping across rows. Hovered rows get a faint wash (`white/3.5%`), and only a small element such as the arrow turns volt.
- Buttons fill from the pointer's entry point with a slightly lighter tone of themselves, not an inversion.
- The route change is a short ink veil lifting plus a hairline across the top (about 0.5 s).
- The stage texture is a static CSS dot grid (`DotField`). The WebGL noise field was removed: it was loud, and some GPUs drew it as a white wash.
- Kept, at a smaller scale: particle words on sign-in and results, odometer scores, letter-by-letter titles, the question deck (a short flick, rotation 2°), the report's 3D paper rise, dock magnification (42→54 px), tilt (≤4°), marquee skew (≤4°) and a small shake on a wrong answer.

All of them are skipped under reduced motion and in jsdom.

## 10. Accessibility notes for the new pieces

- `Title` splits text into spans, so the heading's accessible name is its `aria-label`. In tests, use `getByRole('heading', { name })`; `getByText` cannot find title text.
- Odometers render a screen-reader value plus aria-hidden digit strips. Particle words have an sr-only equivalent.
- Purely decorative faint text (paper section numbers) is drawn with CSS `content: attr()` so it is not text for the contrast audit.
- Unit tests stub `IntersectionObserver` (asynchronously), `ResizeObserver` and canvas in `tests/setup.js`.

## Files

- **Tokens:** `frontend/tailwind.config.js`, `frontend/src/index.css`
- **Motion primitives:** `src/ui/motion.jsx` (Title, Scramble, Odometer, Tilt, ScrollWords, VelocityMarquee, DrawLine, InView, Reveal, Magnetic…)
- **Effects:** `src/ui/fx.jsx` (DotField, ParticleText, Cursor, RouteCurtain, Ambient, Burst, shake, usePointerFill)
- **Page anatomy:** `src/ui/page.jsx` (Page, Section, Stat, Working, Spinner, ErrorNote, Empty, Segmented, Meter)
- **Instruments:** `src/ui/instruments.jsx` (Logo, Gauge, Constellation, StateLegend)
- **Mode mechanics:** `src/ui/mechanics.jsx`
- **Shell:** `src/components/Layout.jsx`, `Navbar.jsx`, `CommandPalette.jsx`, `SessionHydrator.jsx`

## Sources

- Don Norman, *The Design of Everyday Things*: conceptual models, the gulfs of execution and evaluation.
- Steve Krug, *Don't Make Me Think*.
- Adam Wathan & Steve Schoger, *Refactoring UI*: hierarchy through weight and colour, not size alone.
- Jon Yablonski, *Laws of UX* ([lawsofux.com](https://lawsofux.com/)): Hick, Miller, goal-gradient, peak-end, Doherty threshold.
- Emil Kowalski, ["Great animations"](https://emilkowal.ski/ui/great-animations) and ["Good vs great animations"](https://emilkowal.ski/ui/good-vs-great-animations).
- Rauno Freiberg, ["Invisible Details of Interaction Design"](https://rauno.me/craft/interaction-design).
