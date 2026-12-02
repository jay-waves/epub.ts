# Rendering design

This is the authoritative rendering design. Development and validation commands
belong in [AGENTS.md](AGENTS.md); terminology belongs in [GLOSSARY.md](GLOSSARY.md).

## Ownership and pipeline

Reader composes EPUB parsing, Renderer, and Typography, and owns navigation,
settings, persistence, input, and UI. Renderer owns mounting, layout, geometry,
pagination, scrolling, and positioning. Typography owns publication styles, fonts,
semantic enhancement, footnotes, code highlighting, and math. Dependencies point
from Reader to the lower layers; Renderer and Typography do not import each other
or Reader. Reader supplies document preparation to the renderer and stylesheet
normalization to the EPUB loader.

```mermaid
flowchart TD
  A[EPUB File / Blob] --> B[ZIP directory, package, spine and TOC]
  B --> C[Extract section and rewrite resource URLs on demand]
  C --> D[Hidden iframe document and reader styles]
  D --> E[Typography, fonts, math and code enhancement]
  E --> F[Writing direction and layout measurement]
  F --> G[Commit section window and position]
  G --> H[Reveal content, interactions and decorations]
  H --> I[Unload frame and release resources]
```

`app/epub/book.ts` retains the current ZIP source until book destruction. URL
opening fetches a Blob directly. ZIP readers disable zip.js workers per instance.
The parser loads sections lazily and rewrites XHTML, CSS, and SVG dependencies into cached Blob URLs.
Section loads reserve a resource pin before awaiting a shared URL. A failed load
releases its reservation. Unloading a frame releases its successful acquisition.
SVG image and use references participate in the same dependency tree. The loader
schedules inline CSS rewrites only for styles containing a URL or import candidate.

`SectionFrame` loads a hidden iframe with `sandbox="allow-same-origin"` (without
scripts), runs document preparation, waits for fonts, measures writing direction
and layout, then observes expansion. Synchronous and asynchronous initialization
failures must both settle its loading promise. Destroy aborts loading, cancels
scheduled expansion, and releases document references.

Typography derives direction from the document language, using book metadata as a
fallback. Fixed documents retain their publisher layout. Reflowable preparation
starts font loading, conditionally loads highlight.js, applies font mapping,
semantics, tables, footnotes, images, and reader styles, and waits for fonts.
Reflowable prose scales from the publication’s computed font sizes. Code and links
use the reader’s monospace size. The book stylesheet controls line height, spacing,
colors and component layout. Headings prefer to stay with the next block. Native
table captions sit below their table, and long cell text may wrap within a column.
Language-specific font stacks inherit from the document or a nested language span.

### MathML typography

`app/typography/math/` owns equation styles, markup normalization and operator
spacing. Typography normalizes the content before measuring publisher text and
typesets equations after fonts load. Browser layout follows
[MathML Core](https://www.w3.org/TR/mathml-core/). Legacy markup uses the
[MathML 3 presentation rules](https://www.w3.org/TR/MathML3/chapter3.html).

Native MathML repairs split word subscripts in rendered math rows: after an
explicitly upright single-letter subscript, adjacent single-letter identifiers
extend the label up to an operator, space, group, or differently styled token.
Inline math requires at least two continuation letters to preserve ambiguous
products such as `x_i y`.

New Computer Modern Math supplies the mathematical alphabets, operators and
stretch metrics. Chapters with math request this font before initial measurement.
A single variable uses native mathematical italics. Numbers, names such as
`sin`, and text are upright by default. The nearest supported `mathvariant`
selects the alphabet in every layout slot. The reader maps ordinary letters and
digits to their [Unicode mathematical forms](https://www.w3.org/TR/mathml-core/#mathematical-alphanumeric-symbols)
in the rendered chapter. Encoded symbols retain their authored form. CFI text
offsets refer to the original book even when a displayed letter takes two
UTF-16 code units. Publication prose fonts and emphasis yield to math roles.

Equation tables honor left, center and right alignment by column. Row lists override
table lists, the final entry repeats, and an explicit cell alignment takes priority.
Spanning cells count toward their logical columns. Tables requesting zero column
spacing leave the internal join to the operators’ own spacing. Native operators use MathML dictionary spacing at text and display size.
Within smaller math styles, binary operators, relations, and punctuation between operands lose their automatic side spaces, as in TeX scripts.
In a row, a sign after a relation, binary operator, punctuation, or opening delimiter takes prefix form.
Following [KaTeX’s atom spacing](https://github.com/KaTeX/KaTeX/blob/main/src/spacingData.ts),
a multi-letter function marked by ApplyFunction gets a thin space (one sixth of an em)
after a preceding identifier or number and before a bare argument. For a scripted
function the space follows the entire name and its script.
Fenced arguments keep their native spacing. Explicit operator forms and side spaces take precedence.
Inline and display equations take their surrounding text size. Equation roots default
to normal weight, style and case so surrounding prose emphasis leaves mathematical
variants to the tokens. MathML and the font's
math metrics size fraction operands and scripts according to their nesting depth.
Fractions have 0.1em of space on each side. Radicands reserve 0.1em above their
contents for clearance under the radical bar. Single identifiers under an explicit
over-accent request dotless glyphs unless the accent is marked as dotted.
Display equations center within the line, allow horizontal scrolling for wide
expressions, and reserve vertical space for glyph overhang. Their tables inherit
the surrounding math style unless the book sets displaystyle. Legacy thin, medium
and thick fraction rules map to 50%, 100% and 200% of the font’s default rule.
In display rows, words in mtext get a quarter-em gap against adjacent operands.
Explicit spaces and operator spacing take precedence. Script and fraction slots keep
their original children.
Native legacy mfenced elements become rows with explicit fences and separators. Round and square fences around simple token rows use text-sized glyphs; fractions, scripts, tables and explicit delimiter sizes retain native stretching. Authored stretchy attributes take precedence. Display spacing follows the reader’s paragraph spacing within a bounded range. Numbered equations share a line with a muted, vertically centered label when they fit; a wider equation uses the full line with its label below at the trailing edge.

### Frame preparation

Each frame runs preparation once. Math and code enhancement can
proceed concurrently; cancellation is checked across async boundaries. Failed
highlighting leaves original content intact. The image preparation pass marks zoom
targets before Reader binds a document-level click handler. Fonts and
late resource expansion can trigger further layout; initial measurement does not
prove all images have reached their final dimensions.

## Modes and section windows

| Mode | Layout and navigation |
| --- | --- |
| Paginated | Continuous column track across sections; `prev`/`next` move one column, `prevPage`/`nextPage` move the visible column count. |
| Scrolled | Continuous section track; screen movement is a viewport-sized scroll, not a discrete page number. |
| Fixed | Publication-defined pages scale to fit. A replacement spread commits and announces its documents only after all requested pages load. A failed load keeps the current spread visible. |

`ReaderView` loads the selected renderer on demand. Paginated and scrolled modes share
`ReflowableSpine` for loading, styles, and virtual section windows. Each renderer
owns its track, visible-position sampling, boundary decisions, and movement plans.
An iframe is the indivisible section layout unit; windowing does not split a large
chapter into smaller documents.

The reflowable window pipeline is:

1. Resolve a semantic target and prepare hidden frames through `SpineBuffer`.
2. Finish document enhancement and measurement before committing membership.
3. Lay out the committed frames on the mode's track. When sections before the
   active section change, compensate the viewport by its old/new offset difference.
4. Project the target to physical coordinates and record the actual browser landing.
   `ScrollCoordinator` suppresses duplicate programmatic scroll sampling; user
   scroll sampling is coalesced per animation frame.
5. Commit a section-bound position and let Reader derive CFI and book progress.

`SpineBuffer` owns staged/committed membership and stale loads; Track owns geometry;
`NavigationTransaction` owns movement/reflow exclusion; `SectionFrame` owns its
document lifetime. Cache preparation can run asynchronously in both directions.
Reconciliation uses layout/viewport snapshots, generation and membership revisions,
and a navigation-safe commit. Waiting work rechecks ownership after waking.
Cache scheduling uses animation frames and must never restart after destruction.
Styles also apply to staged frames. A frame measured against an older layout
revision is measured again when it joins the window. Prefetch stops at changes
in writing direction. Distant navigation stages the destination before replacing
the visible window and checks its revision at commit.
Page turns count measured content columns and clamp to the first or last column
at book boundaries.

## Positions and cancellation

`ReadingPosition` (`index`, `fraction`, optional `range`) is the sole logical
position crossing layout boundaries. Fraction is always available as fallback.
A Range must belong to that section's currently mounted document. Pixel offsets,
column numbers, and window coordinates stay internal and must not be persisted.
Neither a Range nor a fraction may be borrowed from another section.

Reader persists an exact CFI when possible and always retains whole-book progress
as fallback. A missing Range must not produce a synthetic section-start CFI.
Reflow and mode changes retain the logical reading edge; user movement samples a
new edge. Restoration aligns to the first visible column or top reading inset,
clamped to book boundaries. Active navigation keeps an already visible target in
place. Geometry uses a cloned Range; CFI persistence uses its collapsed start.

For paginated and scrolled modes, only `#scrollTo()` commits ReadingPosition and
emits `relocate`. Animation frames and intermediate cache jumps change physical
offsets only. Cancellation, destruction, or mode replacement invalidates the old
navigation revision before it can commit. Direct user scrolling supersedes queued
and animated scroll navigation. Layout changes coalesce into reflow after navigation;
cache membership commits wait for navigation to be idle. The shared transaction
understands exclusion, not mode-specific geometry.

Mode switching is serialized. Prepare a hidden replacement renderer and navigate
it to the semantic target before swapping the active renderer. Failure destroys
the replacement and retains the old renderer and input mode. Each document is
prepared for its owning renderer's mode. Content observers bind after the new
renderer becomes active. Destroying the view aborts both renderers, including
pending document preparation. An unusable CFI falls back to the original section
fraction in the replacement document.

Scrolled boundaries use `contentExtent` with a 2 CSS pixel tolerance.
`physicalExtent` includes trailing alignment space and must not affect progress
or end-of-book detection. Visible Range sampling uses the iframe/viewport
intersection converted into iframe coordinates: top for horizontal writing, left
for vertical-lr, right for vertical-rl. Hidden frames cannot supply visible Ranges.
Cache changes can preserve a CFI while changing track pixels; compare semantic
anchors when checking position preservation.

## Input and decorations

OverlayInput excludes reader gestures while an overlay owns input and consumes
the dismissing gesture. Content ownership resolves controls, links, annotations,
zoomable images, then ordinary content. Generic focusability is a fallback and
must not hide link semantics. Retain the strongest claim through gesture end.
Escape from the reader shell or a section closes the image zoom, including
during loading, decoding, and the opening transition.

Selection takes priority over page gestures. Secondary press with a selection
opens its context menu without starting a drag; primary selection movement suppresses
the following click. Only clicks on selectable characters wait for double-click word selection.
Repeated clicks on empty space in the page-turn zones each request a turn. Repeated navigation keydowns also request one step each.
Rapid turns accelerate the remaining motion from the current frame and shorten the next
animation according to the input interval. Unstarted turns more than one input behind
commit directly to keep a held key from building an animation backlog. After a pause, normal timing resumes. Selection-edge
following requires active primary selection in the current document. Release,
cancel, context menu, and blur terminate delayed work.

Frame coordinates are projected through the iframe scale for taps, menus, and
annotation hits. Annotation hit testing ignores search decorations. Direct
panning follows the physical scroll axis. Reading-order commands use the active
renderer’s scroll direction.
Right-button page dragging advances left/up and returns right/down, with horizontal
reversal for RTL. Release needs 40 CSS pixels and a dominant axis at least 1.2 times
the other; grab feedback begins after 150 ms or 8 pixels. Escape, blur, lost capture,
extra buttons, overlays, and section unload cancel it. Quick right clicks retain
context menus. Controls and other semantic owners retain priority.

Annotations retain logical CFI identities across remounts, not live DOM Ranges.
Relocation is the persistence boundary. Debounced and queued position writes hold
only the CFI and progress fraction from the relocation. Annotation saves capture both book generation and edit
revision: a completed save must not clear later edits or another book's state.

## Search

Compile Segmenter, Collator, and the normalized needle once per query. Stream DOM
text through a query-sized window preserving cross-node matches, Unicode graphemes,
normalized whitespace, and overlapping matches. `find` returns synchronous ranges;
`scan` supplies batch checkpoints so book search can yield and honor cancellation,
even for a long chapter without matches. Parsing and individual platform segmentation
calls remain synchronous: cancellation is cooperative, not worker interruption.

Source documents provide persistent CFIs; enhanced rendered documents are searched
separately because typography can change structure. A query-scoped WeakMap caches
at most 200 matching ranges per rendered document. Returned anchors clone ranges;
a remounted document is a new key. Clearing a query removes decorations and its
cache. Rendered text is assumed stable after enhancement, not live editable text.

## Memory, cleanup, and performance boundaries

| Owner | Retention and limits |
| --- | --- |
| ZIP source | The current archive remains available for the open book. Decompression creates additional data. |
| ResourceCache | Default 64 MiB budget, trimming toward 48 MiB using Blob sizes and LRU. Only unpinned resources without parent references can be evicted; active dependency trees may exceed the budget. Eviction revokes URLs and releases child references. |
| SpineBuffer | Preload two viewports in either direction, retain three; at most 16 loads per direction per reconciliation. These are window heuristics, not a hard iframe or memory cap. |
| Mounted/staged frames | DOM, styles, fonts, layout, decoded images, decorations, and browser compositor allocations are outside the Blob budget. Large chapters remain large layout units. |
| Search | Up to 200 cached rendered matches per document per query, plus source scanning and results. |
| Saving | Browser saves copy compressed entries and write a fresh annotation entry. Before overwriting the source file, the reader switches to the generated Blob and drains reads of the original snapshot. ZIP output and temporary buffers can coexist with reading resources. |

Frame removal emits `section-unload`, destroys its view, removes DOM, and releases
section resources. ReaderView aborts the document lifetime on unload, releasing
input and interaction listeners. Clearing the spine disposes staged and committed
frames and invalidates pending loads. Reader disposal aborts navigation and
destroys the view and book. App teardown also removes interactions, listeners, and
decorations around book changes.

The pipeline uses browser DOM layout, not a PDF raster/WASM-to-canvas pipeline.
Do not infer zero-copy behavior or total memory bounds from Blob accounting or
window size. Likely costs include ZIP extraction and URL rewriting, document parsing,
typography/math/highlighting, font waits, style/layout, large decoded images, search,
and save compression. Measure these separately on representative books before
changing scheduling or retention. Generated fixtures verify selected invariants,
not every publication, writing mode, delayed image, or native file-picker path.

The original renderer and parser derive from
[foliate-js](https://github.com/johnfactotum/foliate-js); retain
[the renderer license](app/renderer/LICENSE.txt).
