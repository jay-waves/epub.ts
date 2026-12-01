import { Overlay } from './shared/overlay.js'
import type { OverlayDraw, OverlayDrawOptions } from './shared/overlay.js'
import { AnnotationCache } from './shared/annotation-cache.js'
import { fractionAnchor, rangeBelongsToDocument, readingEdgeRange, resolveSemanticTarget } from './shared/navigation.js'
import type {
    DocumentAnchorResolver,
    RelocateDetail,
    SectionAnchor,
} from './shared/navigation.js'
import { createRenderer, rendererModeForBook } from './renderer-factory.js'
import type { Renderer, RendererStyles } from './renderer.js'
import type { RenderMode } from './shared/flow-geometry.js'
import type { ReaderAnnotation } from '../epub/annotation.js'

export type { Renderer } from './renderer.js'
export type { ReadingPosition, RelocateDetail, RelocationReason } from './shared/navigation.js'

export type TocItem = {
    label?: string
    href?: string
    subitems?: TocItem[]
}

export type LocalizedText = string | Record<string, string>
export type ContributorDetails = {
    code?: string
    name?: LocalizedText
    role?: string[]
    scheme?: string
    sortAs?: LocalizedText
}
export type Contributor = LocalizedText | ContributorDetails
export type Identifier = string | { scheme?: string, value?: string }
export type Collection = LocalizedText | { name?: LocalizedText, position?: number | string }
export type PublicationViewport = string | { height: number | string, width: number | string }

export type BookMetadata = {
    altIdentifier?: Identifier | Identifier[]
    title?: LocalizedText
    author?: Contributor | Contributor[]
    belongsTo?: { collection?: Collection | Collection[], series?: Collection | Collection[] }
    contributor?: Contributor | Contributor[]
    description?: string
    identifier?: string
    language?: string | string[]
    modified?: string
    pageBreakSource?: string
    published?: string
    publisher?: Contributor | Contributor[]
    rights?: string
    sortAs?: LocalizedText
    source?: Identifier | Identifier[]
    subject?: Contributor | Contributor[]
    subtitle?: string
}

export type BookRendition = {
    flow?: string
    layout?: string
    orientation?: string
    spread?: string
    viewport?: PublicationViewport
}

export type BookSection = {
    cfi: string
    createDocument: () => Promise<Document>
    id: string
    linear?: string
    load: () => Promise<string | null>
    pageSpread?: string
    resolveHref: (href: string) => string
    size: number
    unload: () => void
}

export type { DocumentAnchorResolver, SectionAnchor } from './shared/navigation.js'
export type ResolvedNavigationTarget = {
    anchor?: SectionAnchor
    index: number
    select?: boolean
}

export type Book = {
    dir?: string
    destroy: () => void | Promise<void>
    getTOCFragment: (doc: Document, id?: string) => Element | null
    isExternal: (href: string) => boolean
    landmarks?: Array<{ href?: string, type: string[] }>
    loadText: (path: string) => Promise<string | null>
    metadata?: BookMetadata
    pageList?: TocItem[]
    rendition: BookRendition
    resolveCFI: (cfi: string, filter?: (node: Node) => number) => ResolvedNavigationTarget
    resolveHref: (href: string) => ResolvedNavigationTarget | null
    sections: BookSection[]
    splitTOCHref: (href?: string) => [path: string, fragment?: string]
    toc?: TocItem[]
}

export type Content = {
    doc: Document
    index: number
    overlay?: Overlay
}

type ViewNavigation = {
    attach(renderer: Renderer): void
    cfi(index: number, range?: Range): string
    go(target: string, options?: { select?: boolean }): Promise<ResolvedNavigationTarget>
    label(index: number): string
    resolve(target: string): ResolvedNavigationTarget | undefined
}

export type Decoration = {
    draw: OverlayDraw
    drawOptions?: OverlayDrawOptions
    key: string
    target: string | DocumentAnchorResolver
}

type LoadedContent = Content & { overlay: Overlay }
type ContentDocument = Pick<Content, 'doc' | 'index'>

type ViewEvents = {
    'draw-annotation': {
        annotation: ReaderAnnotation
        doc: Document
        draw: <Options extends OverlayDrawOptions>(func: OverlayDraw<Options>, options?: Options) => void
        range: Range
    }
    'section-load': ContentDocument
    relocate: RelocateDetail
    'show-annotation': { index: number, range?: Range, value: string, point?: { x: number, y: number } }
}

export class ReaderView extends HTMLElement {
    #root = this.attachShadow({ mode: 'closed' })
    #contents = new WeakMap<Document, AbortController>()
    #annotations = new AnnotationCache<ReaderAnnotation>()
    #destroyed = false
    #opened = false
    #decorations = new Map<number, Map<string, Decoration>>()
    #announcedOverlays = new WeakSet<Overlay>()
    #rendererEvents = new Map<Renderer, AbortController>()
    #relocations = new WeakMap<Renderer, RelocateDetail>()
    #styles?: RendererStyles
    #switch: Promise<void> = Promise.resolve()
    book?: Book
    navigation?: ViewNavigation
    renderer!: Renderer
    enhanceRenderedDocument?: (doc: Document, index: number, signal: AbortSignal, mode: RenderMode) => Promise<void> | void

    get renderMode() {
        return this.renderer?.mode ?? 'paginated'
    }
    async open(book: Book, navigation: ViewNavigation) {
        if (this.#opened) throw new Error('A renderer view can only open one book')
        this.#opened = true
        if (this.#destroyed) throw new DOMException('View destroyed', 'AbortError')
        this.book = book
        this.navigation = navigation

        const renderer = this.#ownRenderer(await createRenderer(rendererModeForBook(book)))
        this.renderer = renderer
        try {
            if (this.#styles) renderer.setStyles?.(this.#styles)
            await renderer.open(book)
            if (this.#destroyed) throw new DOMException('View destroyed', 'AbortError')
            this.#root.append(renderer)
        } catch (error) {
            this.#disposeRenderer(renderer)
            throw error
        }
    }
    observeContent(bind: (content: ContentDocument, signal: AbortSignal) => void, signal: AbortSignal) {
        const attach = (content: ContentDocument) => {
            const documentSignal = this.#contents.get(content.doc)?.signal
            if (documentSignal && !documentSignal.aborted && !signal.aborted)
                bind(content, AbortSignal.any([documentSignal, signal]))
        }
        this.addEventListener('section-load', event => attach(event.detail), { signal })
        this.renderer?.getContents().forEach(attach)
    }
    #ownRenderer(renderer: Renderer) {
        if (this.#destroyed) {
            renderer.destroy()
            throw new DOMException('View destroyed', 'AbortError')
        }
        const events = new AbortController()
        this.#rendererEvents.set(renderer, events)
        const rendererSignal = events.signal
        renderer.beforeRenderDocument = async (doc, index) => {
            rendererSignal.throwIfAborted()
            const content = new AbortController()
            this.#contents.set(doc, content)
            try {
                const lifetime = AbortSignal.any([rendererSignal, content.signal])
                await this.enhanceRenderedDocument?.(doc, index, lifetime, renderer.mode)
                lifetime.throwIfAborted()
            } catch (error) {
                content.abort()
                if (this.#contents.get(doc) === content) this.#contents.delete(doc)
                throw error
            }
        }
        renderer.setAttribute('exportparts', 'filter')
        renderer.addEventListener('section-load', event => {
            if (renderer === this.renderer)
                this.#emit('section-load', (event as CustomEvent<ContentDocument>).detail)
        }, { signal: rendererSignal })
        renderer.addEventListener('section-unload', event =>
            this.#onUnload((event as CustomEvent<{ doc: Document }>).detail),
        { signal: rendererSignal })
        renderer.addEventListener('relocate', e => {
            const detail = (e as CustomEvent<RelocateDetail>).detail
            this.#relocations.set(renderer, detail)
            if (renderer === this.renderer) {
                this.#emit('relocate', detail)
            }
        }, { signal: rendererSignal })
        renderer.addEventListener('request-overlay', event => {
            const detail = (event as CustomEvent<{
                attach: (overlay: Overlay) => void
                doc: Document
                index: number
            }>).detail
            detail.attach(this.#createOverlay(detail, renderer))
        }, { signal: rendererSignal })
        return renderer
    }
    #disposeRenderer(renderer: Renderer) {
        const events = this.#rendererEvents.get(renderer)
        if (!events) return
        this.#rendererEvents.delete(renderer)
        this.#relocations.delete(renderer)
        try {
            renderer.destroy()
        } finally {
            events.abort()
            renderer.remove()
        }
    }
    setRenderMode(mode: Exclude<RenderMode, 'fixed'>, configure?: (renderer: Renderer) => void) {
        this.#switch = this.#switch.catch(() => {}).then(() =>
            this.#replaceRenderer(mode, configure))
        return this.#switch
    }
    async #replaceRenderer(mode: Exclude<RenderMode, 'fixed'>, configure?: (renderer: Renderer) => void) {
        if (this.#destroyed) throw new DOMException('View destroyed', 'AbortError')
        const current = this.renderer
        if (!current || current.mode === 'fixed' || current.mode === mode) {
            if (current?.mode === mode) configure?.(current)
            return
        }

        current.capturePosition?.()
        const target = this.#readingTarget(current)
        current.cancelNavigation?.()
        const next = this.#ownRenderer(await createRenderer(mode))
        try {
            this.#copyRendererAttributes(current, next)
            configure?.(next)
            if (this.#styles) next.setStyles?.(this.#styles)
            const { width, height } = this.getBoundingClientRect()
            Object.assign(next.style, {
                position: 'fixed',
                left: '-100000px',
                top: '0',
                width: `${width}px`,
                height: `${height}px`,
                visibility: 'hidden',
            })
            this.#root.append(next)
            await next.open(this.book!)
            if (target) {
                await next.goTo(target)
                if (!this.#relocations.has(next) && typeof target.anchor === 'object'
                    && target.anchor.kind === 'reading-position')
                    await next.goTo({ index: target.index, anchor: target.anchor.fallback })
                if (!this.#relocations.has(next) && !this.#destroyed)
                    throw new Error('Could not position the replacement renderer')
            }
            if (this.#destroyed) throw new DOMException('View destroyed', 'AbortError')
        } catch (error) {
            this.#disposeRenderer(next)
            throw error
        }

        this.renderer = next
        this.navigation!.attach(next)
        for (const { doc, index, overlay } of next.getContents()) {
            this.#emit('section-load', { doc, index })
            if (overlay) this.#announceOverlay(doc, overlay, index)
        }
        for (const property of ['position', 'left', 'top', 'width', 'height', 'visibility'])
            next.style.removeProperty(property)
        this.#disposeRenderer(current)
        const relocation = this.#relocations.get(next)
        if (relocation) this.#emit('relocate', { ...relocation, reason: 'anchor' })
    }
    #readingTarget(renderer: Renderer): ResolvedNavigationTarget | undefined {
        const location = this.#relocations.get(renderer)
        if (!location) return
        try {
            const edge = readingEdgeRange(location.range)
            const cfi = edge && this.navigation?.cfi(location.index, edge)
            return resolveSemanticTarget(location, cfi, value => this.navigation?.resolve(value))
        } catch (error) {
            console.warn('Could not transfer the exact reading position.', error)
            return { index: location.index, anchor: fractionAnchor(location.fraction) }
        }
    }
    #copyRendererAttributes(source: Renderer, target: Renderer) {
        for (const { name, value } of source.attributes) {
            if (name !== 'style') target.setAttribute(name, value)
        }
    }
    setStyles(styles: RendererStyles, options?: { reflow?: boolean }) {
        this.#styles = styles
        for (const renderer of this.#rendererEvents.keys()) renderer.setStyles?.(styles, options)
    }
    destroy() {
        if (this.#destroyed) return
        this.#destroyed = true
        for (const renderer of this.#rendererEvents.keys()) this.#disposeRenderer(renderer)
        this.#annotations.clear()
        this.#decorations.clear()
        this.navigation = undefined
        this.book = undefined
    }
    #emit<EventName extends keyof ViewEvents>(
        name: EventName,
        detail: ViewEvents[EventName],
        cancelable = false,
    ) {
        return this.dispatchEvent(new CustomEvent(name, { detail, cancelable }))
    }
    #onUnload(detail: { doc: Document }) {
        this.#contents.get(detail.doc)?.abort()
        this.#contents.delete(detail.doc)
    }
    async addAnnotation(annotation: ReaderAnnotation, remove = false, target?: { index: number, range: Range }) {
        const navigation = this.navigation
        if (!navigation) return
        const { value } = annotation
        const currentIndex = this.#annotations.indexOf(value)
        const hasVisibleRange = currentIndex !== undefined
            && Boolean(this.#getOverlay(currentIndex)?.overlay.getRange(value))
        const resolved: ResolvedNavigationTarget | undefined = target
            ? { index: target.index, anchor: () => target.range }
            : currentIndex !== undefined && (remove || hasVisibleRange)
                ? { index: currentIndex }
            : navigation.resolve(value)
        const index = resolved?.index ?? currentIndex
        if (index === undefined) return
        if (remove) this.#annotations.delete(value)
        else this.#annotations.set(index, annotation)
        const anchor = resolved?.anchor
        return this.#paintAnnotation(annotation, index, anchor, remove)
    }
    #paintAnnotation(annotation: ReaderAnnotation, index: number, anchor?: SectionAnchor, remove = false) {
        const { value } = annotation
        const obj = this.#getOverlay(index)
        if (obj) {
            const { overlay, doc } = obj
            if (remove) overlay.remove(value)
            else {
                let range: Element | Range | null = overlay.getRange(value) ?? null
                if (!range) {
                    try {
                        range = typeof anchor === 'function' ? anchor(doc) : null
                    } catch (error) {
                        console.warn('Could not restore annotation range.', error)
                    }
                }
                const Range = doc.defaultView?.Range
                if (!Range || !(range instanceof Range) || !rangeBelongsToDocument(range, doc))
                    return { index, label: this.navigation?.label(index) ?? '' }
                const draw = <Options extends OverlayDrawOptions>(func: OverlayDraw<Options>, opts?: Options) =>
                    overlay.add(value, range, func, opts)
                this.#emit('draw-annotation', { draw, annotation, doc, range })
            }
        }
        const label = this.navigation?.label(index) ?? ''
        return { index, label }
    }
    deleteAnnotation(annotation: ReaderAnnotation) {
        return this.addAnnotation(annotation, true)
    }
    #getOverlay(index: number): LoadedContent | undefined {
        return this.renderer.getContents()
            .find((content): content is LoadedContent =>
                content.index === index && Boolean(content.doc && content.overlay))
    }
    #createOverlay({ doc, index }: { doc: Document, index: number }, renderer: Renderer) {
        const overlay = new Overlay()
        const signal = this.#contents.get(doc)?.signal
        doc.addEventListener('contextmenu', e => {
            const [value, range] = overlay.hitTest(e)
            if (!value) return
            if (e.cancelable) e.preventDefault()
            e.stopImmediatePropagation()
            this.#emit('show-annotation', { value, index, range, point: { x: e.clientX, y: e.clientY } })
        }, { signal })

        queueMicrotask(() => {
            if (!signal?.aborted && renderer === this.renderer)
                this.#announceOverlay(doc, overlay, index)
        })
        return overlay
    }
    #announceOverlay(doc: Document, overlay: Overlay, index: number) {
        if (this.#announcedOverlays.has(overlay)) return
        this.#announcedOverlays.add(overlay)
        for (const item of this.#decorations.get(index)?.values() ?? [])
            this.#paintDecoration(doc, overlay, item)
        for (const annotation of this.#annotations.forSection(index)) {
            const resolved = this.navigation?.resolve(annotation.value)
            if (resolved?.index === index)
                this.#paintAnnotation(annotation, index, resolved.anchor)
        }
    }
    addDecoration(index: number, decoration: Decoration) {
        const decorations = this.#decorations.get(index)
        if (decorations) decorations.set(decoration.key, decoration)
        else this.#decorations.set(index, new Map([[decoration.key, decoration]]))
        const content = this.#getOverlay(index)
        if (content) this.#paintDecoration(content.doc, content.overlay, decoration)
    }
    removeDecoration(index: number, key: string) {
        const decorations = this.#decorations.get(index)
        decorations?.delete(key)
        if (!decorations?.size) this.#decorations.delete(index)
        this.#getOverlay(index)?.overlay.remove(key)
    }
    #paintDecoration(doc: Document, overlay: Overlay,
        { key, target, draw, drawOptions }: Decoration) {
        const anchor = typeof target === 'string'
            ? this.navigation?.resolve(target)?.anchor
            : target
        let range = null
        try {
            range = typeof anchor === 'function' ? anchor(doc) : null
        } catch (error) {
            console.warn('Could not resolve decoration range.', error)
        }
        const Range = doc.defaultView?.Range
        if (Range && range instanceof Range)
            overlay.add(key, range, draw, { ...drawOptions, hitTest: false })
    }
}

export interface ReaderView {
    addEventListener<EventName extends keyof ViewEvents>(
        type: EventName,
        listener: (this: ReaderView, event: CustomEvent<ViewEvents[EventName]>) => void,
        options?: boolean | AddEventListenerOptions,
    ): void
    addEventListener(
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | AddEventListenerOptions,
    ): void
}

customElements.define('epub-view', ReaderView)
