import type { SpineEntry } from '../shared/spine-state'
import { ReflowableSpine } from '../shared/reflowable-spine'
import {
    anchorForPosition,
    anchorRange,
    animateNumber,
    PAGE_TURN_MS,
    PageTurnTiming,
    createReadingPosition,
    easeOutQuad,
    fractionAnchor,
    getAnchorRect,
    isFractionAnchor,
    NavigationTransaction,
    resolveSectionAnchor,
    setSelectionTarget,
    uncollapseRange,
    type RenderedAnchor,
    type ReadingPosition,
    type RelocateDetail,
    type RelocationReason,
} from '../shared/navigation'
import {
    isAtPaginatedBookEdge,
    planPaginatedNavigation,
} from './paginated-navigation'
import {
    SectionFrame,
    type SectionDirection,
} from '../shared/section-frame'
import { getPaginatedAnchorOffset, getPaginatedColumnGeometry } from './paginated-layout'
import { PaginatedTrack } from './paginated-track'
import { bindPaginatedSelection } from './paginated-selection'
import type { Book, ResolvedNavigationTarget } from '../reader-view.js'
import type { ReflowableRenderer, RendererStyles } from '../renderer'
import { getLayoutGap } from '../shared/flow-geometry'
import { observeSettledResize } from '../shared/settled-resize'

type PreferredPosition = {
    entry: SpineEntry<SectionFrame>
    fraction: number
    range?: Range
}

// NOTE: everything here assumes the so-called "negative scroll type" for RTL
export class PaginatedRenderer extends HTMLElement implements ReflowableRenderer {
    beforeRenderDocument?: (doc: Document, index: number) => Promise<void> | void
    static observedAttributes = [
        'gap', 'margin',
        'max-inline-size', 'max-column-inline-size',
        'max-column-count',
    ]
    #bookDir?: string
    #stopObservingResize?: () => void
    #handleViewportResize = () => {
        const containerRect = this.#container.getBoundingClientRect()
        const viewportRect = this.getBoundingClientRect()
        const changed = Math.abs(containerRect.width - this.#containerWidth) >= 0.5
            || Math.abs(containerRect.height - this.#containerHeight) >= 0.5
            || Math.abs(viewportRect.width - this.#viewportWidth) >= 0.5
            || Math.abs(viewportRect.height - this.#viewportHeight) >= 0.5
        if (!changed) return

        this.#containerWidth = containerRect.width
        this.#containerHeight = containerRect.height
        this.#viewportWidth = viewportRect.width
        this.#viewportHeight = viewportRect.height
        this.#viewportMeasured = true
        this.#invalidateViewportGeometry()
    }
    #top!: HTMLElement
    #background!: HTMLElement
    #container!: HTMLElement
    #track!: HTMLElement
    #spine!: ReflowableSpine
    #turnTiming = new PageTurnTiming()
    #navigation = new NavigationTransaction(() => this.#scheduleRender())
    #vertical = false
    #rtl = false
    #writingMode: SectionDirection['writingMode'] = 'horizontal-tb'
    #position?: ReadingPosition
    #targetAnchor: RenderedAnchor = fractionAnchor(0)
    #motion?: AbortController
    #scrollBounds: [number, number, number] | null = null
    #renderFrame?: number
    #containerWidth = 0
    #containerHeight = 0
    #viewportWidth = 0
    #viewportHeight = 0
    #viewportMeasured = false
    #pageSize = 0
    #turnSize = 1
    #edgeTurns = 1
    #pageOrigin = 0
    #layoutRevision = 0
    #trackLayoutInvalid = false
    #destroyed = false
    constructor() {
        super()
        const root = this.attachShadow({ mode: 'closed' })
        root.innerHTML = `<style>
        :host {
            display: block;
            container-type: size;
        }
        :host, #top {
            box-sizing: border-box;
            position: relative;
            overflow: hidden;
            width: 100%;
            height: 100%;
        }
        #top {
            --_gap: 7%;
            --_margin: 48px;
            --_max-inline-size: 720px;
            --_max-column-inline-size: var(--_max-inline-size);
            --_max-block-size: 1440px;
            --_max-column-count: 1;
            --_max-column-count-portrait: 1;
            --_max-column-count-spread: var(--_max-column-count);
            --_half-gap: calc(var(--_gap) / 2);
            --_max-width: calc(100% - var(--_gap));
            --_max-height: var(--_max-block-size);
            display: grid;
            grid-template-columns:
                minmax(var(--_half-gap), 1fr)
                var(--_half-gap)
                minmax(0, calc(var(--_max-width) - var(--_gap)))
                var(--_half-gap)
                minmax(var(--_half-gap), 1fr);
            grid-template-rows:
                minmax(var(--_margin), 1fr)
                minmax(0, var(--_max-height))
                minmax(var(--_margin), 1fr);
            &.vertical {
                --_max-column-count-spread: var(--_max-column-count-portrait);
                --_max-width: var(--_max-block-size);
                --_max-height: calc(var(--_max-inline-size) * var(--_max-column-count-spread));
            }
            @container (orientation: portrait) {
                & {
                    --_max-column-count-spread: var(--_max-column-count-portrait);
                }
                &.vertical {
                    --_max-column-count-spread: var(--_max-column-count);
                }
            }
        }
        #background {
            grid-column: 1 / -1;
            grid-row: 1 / -1;
        }
        #container {
            grid-column: 2 / 5;
            grid-row: 2;
            position: relative;
            overflow: hidden;
            scrollbar-width: none;
            overflow-anchor: none;
        }
        #track {
            position: relative;
            width: 100%;
            height: 100%;
        }
        </style>
        <div id="top">
            <div id="background" part="filter"></div>
            <div id="container"><div id="track"></div></div>
        </div>
        `

        this.#top = root.getElementById('top')!
        this.#background = root.getElementById('background')!
        this.#container = root.getElementById('container')!
        this.#track = root.getElementById('track')!
        this.#spine = new ReflowableSpine({
            activeEntry: () => this.#entryAtReadingEdge(),
            backgroundElement: this.#background,
            beforeRenderDocument: (doc, index) => this.beforeRenderDocument?.(doc, index),
            continuous: () => true,
            host: this,
            layout: () => this.#layoutEntries(),
            layoutFor: direction => this.#beforeRender(direction),
            layoutRevision: () => this.#layoutRevision,
            navigation: this.#navigation,
            onClear: () => this.#pageOrigin = 0,
            onMount: entry => bindPaginatedSelection(entry.view.document, {
                signal: entry.view.signal,
                visibleRange: () => {
                    if (entry.view !== this.#spine.currentView) return
                    return this.#visibleRange(entry)
                },
                follow: anchor => {
                    void this.#enqueueNavigation(() => {
                        if (!entry.view.signal.aborted)
                            return this.#scrollToAnchor(anchor, 'scroll', entry)
                    })
                },
                turn: dir => { void this.#turnPage(dir) },
            }),
            restoreViewport: offset => this.#restoreViewport(offset),
            scheduleRender: () => this.#scheduleRender(),
            trackElement: this.#track,
            track: new PaginatedTrack(() => this.size),
            viewportOffset: () => this.start,
            viewport: () => {
                const { start, end } = this.#spine.viewportRange(this.start, this.end)
                return {
                    activeIndex: this.#position?.index ?? -1,
                    viewportEnd: end,
                    viewportSize: this.size,
                    viewportStart: start,
                }
            },
        })
        // Observe only the external viewport. Observing #container as well
        // feeds our own paginated reflow back into ResizeObserver; Edge can
        // oscillate forever near a responsive column-count boundary.
        this.#stopObservingResize = observeSettledResize(
            this, this.#handleViewportResize)
        this.#container.addEventListener('scroll', () =>
            this.dispatchEvent(new Event('scroll')))

        this.addEventListener('relocate', (({ detail }: CustomEvent) => {
            if (detail.reason === 'selection') setSelectionTarget(this.#targetAnchor, 0)
            else if (detail.reason === 'navigation') {
                const target = this.#targetAnchor
                if (isFractionAnchor(target))
                    setSelectionTarget(detail.range, target.fraction === 1 ? 1 : -1)
                else setSelectionTarget(target, -1)
                const cueTarget = isFractionAnchor(target) ? detail.range : target
                this.#spine.showNavigationCue(cueTarget)
            }
        }) as EventListener)
    }
    attributeChangedCallback(name: string, oldValue: string | null, value: string | null) {
        if (value == null || value === oldValue) return
        switch (name) {
            case 'gap':
            case 'margin':
            case 'max-column-count':
                this.#top.style.setProperty('--_' + name, value)
                this.#invalidateViewportGeometry()
                break
            case 'max-inline-size':
            case 'max-column-inline-size':
                // needs explicit `render()` as it doesn't necessarily resize
                this.#top.style.setProperty('--_' + name, value)
                this.#scheduleRender()
                break
        }
    }
    open(book: Book) {
        this.#bookDir = book.dir
        this.#spine.open(book)
    }
    #layoutEntries() {
        if (!this.#spine.entries.length) return
        const layout = this.#spine.layout()
        for (const { entry, physicalStart } of layout.placements) {
            const { style } = entry.view.element
            style.position = 'absolute'
            if (this.#vertical) {
                style.left = '0'
                style.right = 'auto'
                style.top = `${physicalStart}px`
            } else {
                style.left = this.reversed ? 'auto' : `${physicalStart}px`
                style.right = this.reversed ? `${physicalStart}px` : 'auto'
                style.top = '0'
            }
        }
        const side = this.#vertical ? 'height' : 'width'
        const otherSide = this.#vertical ? 'width' : 'height'
        this.#track.style[side] = `${this.#spine.physicalExtent}px`
        this.#track.style[otherSide] = '100%'
    }
    #beforeRender({ vertical }: SectionDirection) {
        const activeVertical = this.#top.classList.contains('vertical')
        this.#top.classList.toggle('vertical', vertical)

        const { width, height } = this.#container.getBoundingClientRect()
        this.#containerWidth = width
        this.#containerHeight = height
        const size = vertical ? height : width

        const style = getComputedStyle(this.#top)
        const viewportRect = this.getBoundingClientRect()
        if (!this.#viewportMeasured) {
            this.#viewportWidth = viewportRect.width
            this.#viewportHeight = viewportRect.height
            this.#viewportMeasured = true
        }
        const spreadWidth = viewportRect.width
        const responsiveColumnCount = spreadWidth >= 2400 ? 3
            : spreadWidth >= 1360 ? 2 : 1
        const maxColumnCount = Math.min(
            parseInt(style.getPropertyValue('--_max-column-count-spread')),
            responsiveColumnCount,
        )
        const maxInlineSize = parseFloat(style.getPropertyValue(
            maxColumnCount > 1 ? '--_max-column-inline-size' : '--_max-inline-size'))
        const margin = parseFloat(style.getPropertyValue('--_margin'))

        const baseGap = getLayoutGap(style.getPropertyValue('--_gap'), size)

        // Responsive policy has already selected the spread count. Do not
        // derive it again from the preferred text width: that would change the
        // number of visible columns when Zoom out crosses a width boundary.
        const {
            columnCount: divisor,
            columnStep,
            columnWidth,
            gap,
            pageSize,
        } = getPaginatedColumnGeometry(
            size, maxColumnCount, maxInlineSize, baseGap)
        const layout = { kind: 'columns' as const,
            height: vertical ? pageSize : height,
            width: vertical ? width : pageSize,
            margin, gap,
            columnWidth, columnCount: divisor, columnStep }
        this.#top.classList.toggle('vertical', activeVertical)
        return layout
    }
    #activateEntry(entry: SpineEntry<SectionFrame>) {
        const { direction, columnCount, columnStep } = entry.view
        const changed = direction.vertical !== this.#vertical
            || direction.rtl !== this.#rtl
            || direction.writingMode !== this.#writingMode
        this.#spine.activate(entry)
        if (changed && this.#spine.entries.length > 1) this.#spine.removeOtherThanCurrent()
        this.#vertical = direction.vertical
        this.#rtl = direction.rtl
        this.#writingMode = direction.writingMode
        this.#top.classList.toggle('vertical', direction.vertical)
        this.#pageSize = Math.max(1, columnCount * columnStep)
        this.#turnSize = Math.max(1, columnStep)
        this.#edgeTurns = Math.max(1, columnCount)
        this.setAttribute('dir', this.reversed ? 'rtl' : 'ltr')
        if (changed) {
            this.#spine.track.reset()
            this.#layoutEntries()
            this.#scrollBounds = null
        }
    }
    render() {
        const view = this.#spine.currentView
        if (!view) return
        if (!this.#navigation.beginReflow()) return
        this.#layoutRevision += 1
        const entry = this.#spine.entryForView()
        const anchor = entry
            ? anchorForPosition(this.#position, entry.index, entry.view.document)
            : fractionAnchor(0)
        if (this.#trackLayoutInvalid) {
            this.#spine.track.reset()
            this.#trackLayoutInvalid = false
        }
        // All entries in this window share a writing direction and viewport.
        const layout = this.#beforeRender(view.direction)
        for (const { view } of this.#spine.entries) view.render(layout, false)
        this.#layoutEntries()
        // Position restoration must use the geometry produced by this reflow,
        // not the page pitch retained from before the viewport resize.
        if (entry) this.#activateEntry(entry)
        // Clear overflow accidentally retained on the inactive axis.
        this.#container[this.#vertical ? 'scrollLeft' : 'scrollTop'] = 0
        void this.#scrollToAnchor(anchor, 'anchor', entry).catch(error => {
            if (!this.#destroyed) console.warn('Failed to restore paginated reading position.', error)
        })
    }
    #scheduleRender() {
        if (this.#destroyed || this.#renderFrame) return
        if (this.#navigation.deferReflow()) return
        this.#renderFrame = requestAnimationFrame(() => {
            this.#renderFrame = undefined
            this.render()
        })
    }
    #invalidateViewportGeometry() {
        if (this.#destroyed) return
        this.#layoutRevision += 1
        this.#trackLayoutInvalid = true
        this.#pageSize = 0
        this.#scrollBounds = null
        this.#scheduleRender()
    }
    get mode() {
        return 'paginated' as const
    }
    get reversed() {
        return !this.#vertical && (this.#rtl || this.#bookDir === 'rtl')
    }
    get scrollProp() {
        return this.#vertical ? 'scrollTop' as const : 'scrollLeft' as const
    }
    get sideProp() {
        return this.#vertical ? 'height' as const : 'width' as const
    }
    get size() {
        if (this.#pageSize) return this.#pageSize
        const size = this.sideProp === 'width'
            ? this.#containerWidth : this.#containerHeight
        return size || this.#container.getBoundingClientRect()[this.sideProp]
    }
    get turnSize() {
        return this.#turnSize
    }
    get edgeTurns() {
        return this.#edgeTurns
    }
    get viewSize() {
        return this.#spine.physicalExtent
    }
    get start() {
        return Math.abs(this.#container[this.scrollProp])
    }
    get end() {
        return this.start + this.size
    }
    get turn() {
        return Math.round((this.start - this.#pageOrigin) / this.turnSize)
    }
    panBy(dx: number, dy: number) {
        if (this.#navigation.busy) return
        const delta = this.#vertical ? dy : dx
        const element = this.#container
        const { scrollProp } = this
        const [offset, a, b] = this.#scrollBounds ?? [element[scrollProp], this.turnSize, this.turnSize]
        const min = this.reversed ? offset - b : offset - a
        const max = this.reversed ? offset + a : offset + b
        element[scrollProp] = Math.max(min, Math.min(max,
            element[scrollProp] + delta))
    }
    async #snap(vx: number, vy: number) {
        return this.#enqueueNavigation(async revision => {
            const velocity = this.#vertical ? vy : vx
            const [offset, backward, forward] = this.#scrollBounds
                ?? [this.start, this.turnSize, this.turnSize]
            const min = Math.abs(offset) - backward
            const max = Math.abs(offset) + forward
            const projected = velocity * (this.reversed ? -this.turnSize : this.turnSize)
            const target = Math.max(min, Math.min(max,
                this.start + (isNaN(projected) ? 0 : projected)))
            const turn = Math.round((target - this.#pageOrigin) / this.turnSize)

            const baseTurn = Math.round((Math.abs(offset) - this.#pageOrigin) / this.turnSize)
            await this.#moveTurns(baseTurn, turn - baseTurn, 'snap', revision)
        })
    }
    settle(velocityX: number, velocityY: number) {
        if ((globalThis.visualViewport?.scale ?? 1) === 1)
            void this.#snap(velocityX, velocityY).catch(error =>
                console.warn('Failed to snap reader page.', error))
    }
    #entryAtReadingEdge() {
        const firstOffset = this.#entryOffset(this.#spine.first)
        const edge = Math.max(0, this.start - firstOffset)
        return this.#spine.findAt(edge)
    }
    #entryOffset(entry = this.#spine.entryForView()) {
        return this.#spine.entryOffset(entry)
    }
    #visibleRange(entry: SpineEntry<SectionFrame>) {
        const offset = this.#entryOffset(entry)
        const start = Math.max(0, this.start - offset)
        const end = Math.min(entry.view.extent, this.end - offset)
        return end > start ? entry.view.visibleRange(start, end) : undefined
    }
    #toPhysicalOffset(logicalOffset: number) {
        return this.reversed ? -logicalOffset : logicalOffset
    }
    #restoreViewport(offset: number) {
        const physicalOffset = this.#toPhysicalOffset(offset)
        this.#container[this.scrollProp] = physicalOffset
        if (this.#scrollBounds) this.#scrollBounds[0] = physicalOffset
    }
    async #scrollTo(offset: number, reason: RelocationReason | null, timing?: () => number,
        preferred?: PreferredPosition) {
        if (this.#destroyed) return false
        const element = this.#container
        const { scrollProp, turnSize } = this
        const commit = () => {
            if (this.#destroyed) return false
            const actualOffset = element[scrollProp]
            const state = this.#navigationState()
            this.#scrollBounds = [
                actualOffset,
                isAtPaginatedBookEdge(state, -1) ? 0 : turnSize,
                isAtPaginatedBookEdge(state, 1) ? 0 : turnSize,
            ]
            if (reason === null) return true
            const entry = preferred?.entry ?? this.#entryAtReadingEdge()
            if (!entry) return false
            const position = createReadingPosition(entry.index,
                preferred?.fraction ?? (this.start - this.#entryOffset(entry)) / entry.view.extent,
                preferred?.range ?? this.#visibleRange(entry))
            const size = Math.min(1, this.size / entry.view.extent)
            this.#activateEntry(entry)
            this.#position = position
            if (reason !== 'selection' && reason !== 'navigation' && reason !== 'anchor')
                this.#targetAnchor = position.range ?? fractionAnchor(position.fraction)

            const detail: RelocateDetail = { ...position, reason, size }
            this.dispatchEvent(new CustomEvent('relocate', { detail }))
            this.#spine.scheduleCache()
            return true
        }

        if (element[scrollProp] === offset) return commit()
        const duration = timing?.() ?? (reason === 'snap' ? PAGE_TURN_MS : 0)
        if (duration > 0 && this.hasAttribute('animated')
            && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
            this.#motion?.abort()
            const motion = new AbortController()
            this.#motion = motion
            try {
                const completed = await animateNumber(
                    element[scrollProp], offset, timing ?? duration, easeOutQuad,
                    x => element[scrollProp] = x,
                    motion.signal,
                )
                return completed && !motion.signal.aborted ? commit() : false
            } finally {
                if (this.#motion === motion) this.#motion = undefined
            }
        }
        element[scrollProp] = offset
        return commit()
    }
    async #scrollToTurn(turn: number, reason: RelocationReason | null, timing?: () => number) {
        const logicalOffset = this.#pageOrigin + this.turnSize * turn
        return this.#scrollTo(this.#toPhysicalOffset(logicalOffset), reason, timing)
    }
    async #scrollToAnchor(anchor: RenderedAnchor, reason: RelocationReason | null = 'anchor',
        entry = this.#spine.entryForView()) {
        if (!entry) return false
        this.#targetAnchor = anchor
        let localOffset: number
        if (isFractionAnchor(anchor)) {
            localOffset = anchor.fraction * Math.max(0, entry.view.extent - 1)
        } else {
            const rect = getAnchorRect(uncollapseRange(anchor))
            if (!rect) return false
            localOffset = entry.view.mapRect(rect).left
        }
        const target = this.#entryOffset(entry) + localOffset
        const preferred = {
            entry,
            fraction: isFractionAnchor(anchor) ? anchor.fraction
                : reason === 'anchor' && this.#position?.index === entry.index
                ? this.#position.fraction
                : Math.min(1, Math.max(0, localOffset / entry.view.extent)),
            range: isFractionAnchor(anchor) ? undefined : anchorRange(anchor),
        }

        if ((reason === 'navigation' || reason === 'selection' || reason === 'scroll')
            && target >= this.start && target < this.end)
            return this.#scrollTo(this.#container[this.scrollProp], reason, undefined, preferred)

        const offset = getPaginatedAnchorOffset(this.#entryOffset(entry), localOffset,
            entry.view.columnStep, this.viewSize, this.size)
        this.#pageOrigin = ((offset % this.turnSize) + this.turnSize) % this.turnSize
        return this.#scrollTo(this.#toPhysicalOffset(offset), reason, undefined, preferred)
    }
    #navigationState() {
        const atBookEnd = this.#spine.nextOutsideWindow(1) == null
        const origin = this.#entryOffset(this.#spine.first)
        const firstTurn = Math.round((origin - this.#pageOrigin) / this.turnSize)
        const columns = Math.round(this.#spine.contentExtent / this.turnSize)
        return {
            atBookEnd,
            atBookStart: this.#spine.nextOutsideWindow(-1) == null,
            firstTurn,
            lastTurn: firstTurn + Math.max(0, columns - (atBookEnd ? this.edgeTurns : 1)),
            turn: this.turn,
        }
    }
    async #goTo({ index, anchor, select = false }: ResolvedNavigationTarget,
        revision = this.#navigation.revision,
        reason: RelocationReason | null = select ? 'selection' : 'navigation') {
        const hasFocus = this.#spine.currentView?.document?.hasFocus()
        const entry = await this.#spine.prepare(index, revision)
        if (!entry || this.#destroyed || revision !== this.#navigation.revision) return false
        this.#activateEntry(entry)
        const resolvedAnchor = resolveSectionAnchor(anchor, entry.view.document)
        const landed = await this.#scrollToAnchor(resolvedAnchor, reason, entry)
        if (landed !== false && hasFocus)
            this.#spine.currentView?.document?.defaultView?.focus()
        return landed !== false
    }
    #enqueueNavigation<T>(task: (revision: number) => T | Promise<T>,
        revision = this.#navigation.revision) {
        return this.#navigation.enqueueCurrent(current => {
            if (this.#destroyed) return
            return task(current)
        }, revision)
    }
    capturePosition() {
        // Only unfinished user motion can supersede the logical reading edge.
        const offset = this.#container[this.scrollProp]
        if (this.#motion || (this.#scrollBounds && offset !== this.#scrollBounds[0]))
            void this.#scrollTo(offset, 'switch')
    }
    cancelNavigation() {
        this.#navigation.invalidate()
        this.#motion?.abort()
        this.#motion = undefined
        this.#scrollBounds = null
    }
    async goTo(target: ResolvedNavigationTarget) {
        const revision = this.#navigation.revision
        if (this.#destroyed) return
        if (this.#spine.contains(target.index))
            await this.#enqueueNavigation(
                current => this.#goTo(target, current), revision)
    }
    get atStart() {
        return isAtPaginatedBookEdge(this.#navigationState(), -1)
    }
    get atEnd() {
        return isAtPaginatedBookEdge(this.#navigationState(), 1)
    }
    async #crossCacheWindow(dir: -1 | 1, revision: number, reason: RelocationReason | null) {
        const index = this.#spine.nextOutsideWindow(dir)
        if (index == null) return false
        return this.#goTo({
            index,
            anchor: fractionAnchor(dir < 0 ? 1 : 0),
            select: false,
        }, revision, reason)
    }
    async #moveTurns(turn: number, delta: number, reason: 'page' | 'snap', revision: number,
        timing?: () => number) {
        if (!delta) {
            await this.#scrollToTurn(turn, reason)
            return
        }
        const direction = delta < 0 ? -1 : 1
        let remaining = Math.abs(delta)
        let crossed = false
        while (remaining && revision === this.#navigation.revision) {
            const action = planPaginatedNavigation({ ...this.#navigationState(), turn }, direction, remaining)
            if (action.kind === 'book-edge') {
                if (crossed || reason === 'snap') await this.#scrollToTurn(turn, reason)
                return
            }
            if (action.kind === 'turn') {
                await this.#scrollToTurn(action.turn, reason, timing)
                return
            }
            // Leave the visible window intact while the destination is loading.
            remaining = action.turnsAfterCross
            if (!await this.#crossCacheWindow(direction, revision, remaining ? null : reason)) return
            crossed = true
            turn = this.turn
        }
    }
    async #turnPage(dir: -1 | 1, turns = 1) {
        if (!this.#spine.currentView) return
        const timing = this.#turnTiming.request()
        return this.#enqueueNavigation(revision =>
            this.#moveTurns(this.turn, dir * Math.max(1, turns), 'page', revision, timing))
    }
    prev() {
        return this.#turnPage(-1)
    }
    next() {
        return this.#turnPage(1)
    }
    prevPage() {
        return this.#turnPage(-1, this.edgeTurns)
    }
    nextPage() {
        return this.#turnPage(1, this.edgeTurns)
    }
    getContents() { return this.#spine.getContents() }
    setStyles(styles: RendererStyles, options?: { reflow?: boolean }) {
        this.#spine.setStyles(styles, options)
    }
    destroy() {
        if (this.#destroyed) return
        this.#destroyed = true
        this.cancelNavigation()
        if (this.#renderFrame !== undefined) cancelAnimationFrame(this.#renderFrame)
        this.#stopObservingResize?.()
        this.#spine.destroy()
    }
}

customElements.define('epub-paginated-renderer', PaginatedRenderer)
