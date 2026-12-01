import type { Book, Content, PublicationViewport, ResolvedNavigationTarget } from '../reader-view.js'
import type { FixedLayoutRenderer } from '../renderer.js'
import type { RelocationReason } from '../shared/navigation.js'
import { loadFrameDocument } from '../shared/frame-document.js'
import { observeSettledResize } from '../shared/settled-resize.js'

type Viewport = { width: number, height: number }
type ViewportSource = PublicationViewport | Record<string, string | number>
type SpreadSide = 'left' | 'right' | 'center'
type Spread = Partial<Record<SpreadSide, number>>
type Frame = {
    element: HTMLDivElement
    index?: number
    iframe?: HTMLIFrameElement
    doc?: Document
    viewport?: Viewport
    pinned?: boolean
}

const parseViewport = (str: string | null | undefined): Viewport | null => {
    const entries = str
        ?.replace(/\s*=\s*/g, '=')
        .split(/[,;\s]/) // NOTE: technically, only the comma is valid
        .filter(Boolean)
        .map(part => part.split('=').map(value => value.trim()))
        .filter(([name, value]) => name && value)
    return entries?.length ? toViewport(Object.fromEntries(entries)) : null
}

const toViewport = (value: ViewportSource | null | undefined): Viewport | null => {
    if (!value || typeof value !== 'object') return null
    const width = Number(value.width)
    const height = Number(value.height)
    return Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
        ? { width, height }
        : null
}

const getViewport = (doc: Document, viewport: PublicationViewport | undefined): Viewport => {
    // use `viewBox` for SVG
    if (doc.documentElement.localName === 'svg') {
        const [, , width, height] = doc.documentElement
            .getAttribute('viewBox')?.trim().split(/[\s,]+/) ?? []
        const parsed = toViewport({ width, height })
        if (parsed) return parsed
    }

    // get `viewport` `meta` element
    const meta = parseViewport(doc.querySelector('meta[name="viewport"]')
        ?.getAttribute('content'))
    if (meta) return meta

    // fallback to book's viewport
    if (typeof viewport === 'string') {
        const parsed = parseViewport(viewport)
        if (parsed) return parsed
    }
    const fallback = toViewport(viewport)
    if (fallback) return fallback

    // if no viewport (possibly with image directly in spine), get image size
    const img = doc.querySelector('img')
    const imageViewport = img && toViewport({ width: img.naturalWidth, height: img.naturalHeight })
    if (imageViewport) return imageViewport

    console.warn('Fixed-layout page has no viewport dimensions.')
    return { width: 1000, height: 2000 }
}

export class FixedRenderer extends HTMLElement implements FixedLayoutRenderer {
    #root = this.attachShadow({ mode: 'closed' })
    #lifecycle = new AbortController()
    #stopObservingResize: () => void
    #spreads: Spread[] = []
    #index = -1
    #frames: Partial<Record<SpreadSide, Frame>> = {}
    #side?: SpreadSide
    #portrait = false
    #navigation = Promise.resolve()
    #book!: Book
    #rtl = false
    beforeRenderDocument?: FixedLayoutRenderer['beforeRenderDocument']
    constructor() {
        super()

        const sheet = new CSSStyleSheet()
        this.#root.adoptedStyleSheets = [sheet]
        sheet.replaceSync(`:host {
            width: 100%;
            height: 100%;
            display: flex;
            justify-content: center;
            align-items: center;
            overflow: auto;
            scrollbar-width: none;
        }`)

        this.#stopObservingResize = observeSettledResize(
            this, () => this.#render())
    }
    get mode(): 'fixed' {
        return 'fixed'
    }
    async #loadFrame(frame: Frame, signal: AbortSignal) {
        signal.throwIfAborted()
        if (frame.index === undefined) return
        const { index, element } = frame
        const src = await this.#book.sections[index].load()
        frame.pinned = Boolean(src)
        signal.throwIfAborted()
        if (!src) throw new Error(`Failed to load spine section ${index}`)

        const iframe = document.createElement('iframe')
        frame.iframe = iframe
        Object.assign(iframe.style, {
            border: '0',
            display: 'block',
            overflow: 'hidden',
            transformOrigin: 'top left',
        })
        iframe.setAttribute('sandbox', 'allow-same-origin')
        iframe.setAttribute('scrolling', 'no')
        iframe.setAttribute('part', 'filter')
        element.append(iframe)
        await loadFrameDocument(iframe, src, signal, async (doc, loadSignal) => {
            frame.doc = doc
            await this.beforeRenderDocument?.(doc, index)
            loadSignal.throwIfAborted()
            frame.viewport = getViewport(doc, this.#book.rendition?.viewport)
        })
    }
    #render() {
        if (!this.#side) return
        const { center, left, right } = this.#frames
        const target = this.#frames[this.#side]
        const { width, height } = this.getBoundingClientRect()
        const spread = this.#book.rendition?.spread
        this.#portrait = spread !== 'both' && spread !== 'portrait' && height > width

        const blank = left?.viewport ?? right?.viewport ?? { width: 0, height: 0 }
        const leftSize = left?.viewport ?? blank
        const rightSize = right?.viewport ?? blank
        const size = center || this.#portrait
            ? target?.viewport ?? blank
            : { width: leftSize.width + rightSize.width, height: Math.max(leftSize.height, rightSize.height) }
        const scale = size.width && size.height ? Math.min(width / size.width, height / size.height) || 1 : 1

        for (const frame of Object.values(this.#frames)) {
            const { element, iframe, viewport = blank } = frame
            if (iframe) Object.assign(iframe.style, {
                width: `${viewport.width}px`,
                height: `${viewport.height}px`,
                transform: `scale(${scale})`,
            })
            Object.assign(element.style, {
                width: `${viewport.width * scale}px`,
                height: `${viewport.height * scale}px`,
                overflow: 'hidden',
                display: this.#portrait && frame !== target ? 'none' : 'block',
                flexShrink: '0',
                marginBlock: 'auto',
            })
        }
    }
    #showSide(side: SpreadSide) {
        if (!this.#canShow(side)) return false
        this.#side = side
        this.#render()
        this.#reportLocation('page')
        return true
    }
    #canShow(side: SpreadSide) {
        return this.#portrait && side !== this.#side && Boolean(this.#frames[side]?.doc)
    }
    open(book: Book) {
        this.#book = book
        const { rendition } = book

        this.#rtl = book.dir === 'rtl'
        const leading = this.#rtl ? 'right' : 'left'
        const trailing = this.#rtl ? 'left' : 'right'

        if (rendition?.spread === 'none')
            this.#spreads = book.sections.map((_, index) => ({ center: index }))
        else this.#spreads = book.sections.reduce<Spread[]>((arr, section, i) => {
            const last = arr[arr.length - 1]
            const { pageSpread } = section
            const newSpread = () => {
                const spread: Spread = {}
                arr.push(spread)
                return spread
            }
            if (pageSpread === 'center') {
                const spread = Object.keys(last).length ? newSpread() : last
                spread.center = i
            } else if (pageSpread === 'left' || pageSpread === 'right') {
                const spread = last.center !== undefined || last[pageSpread] !== undefined || pageSpread === leading && i > 0
                    ? newSpread() : last
                spread[pageSpread] = i
            } else if (last.center !== undefined || last[trailing] !== undefined) {
                newSpread()[leading] = i
            } else {
                const side = last[leading] !== undefined || i === 0 ? trailing : leading
                last[side] = i
            }
            return arr
        }, [{}])
    }
    #reportLocation(reason: RelocationReason) {
        const spread = this.#spreads[this.#index]
        if (!spread || !this.#side) return
        const index = spread[this.#side] ?? spread.left ?? spread.right
        this.dispatchEvent(new CustomEvent('relocate', { detail: { reason, index, fraction: 0, size: 1 } }))
    }
    #disposeFrames(frames: Partial<Record<SpreadSide, Frame>>) {
        for (const { doc, index, element, pinned } of Object.values(frames)) {
            if (doc) this.dispatchEvent(new CustomEvent('section-unload', { detail: { doc } }))
            element.remove()
            if (pinned && index !== undefined) this.#book.sections[index].unload()
        }
    }
    async #goToSpread(index: number, side: SpreadSide, reason: RelocationReason) {
        const spread = this.#spreads[index]
        if (!spread) return
        if (index !== this.#index) {
            const loading = new AbortController()
            const signal = AbortSignal.any([this.#lifecycle.signal, loading.signal])
            const frames: Partial<Record<SpreadSide, Frame>> = {}
            const sides: SpreadSide[] = spread.center === undefined ? ['left', 'right'] : ['center']
            const loads = sides.map(side => {
                const element = document.createElement('div')
                element.dir = 'ltr'
                element.style.display = 'none'
                const frame = { index: spread[side], element }
                frames[side] = frame
                this.#root.append(element)
                return this.#loadFrame(frame, signal)
            })
            try {
                await Promise.all(loads)
                signal.throwIfAborted()
            } catch (error) {
                loading.abort(error)
                await Promise.allSettled(loads)
                this.#disposeFrames(frames)
                throw error
            }
            this.#disposeFrames(this.#frames)
            this.#frames = frames
            this.#index = index
            for (const content of this.getContents())
                this.dispatchEvent(new CustomEvent('section-load', { detail: content }))
        }
        this.#side = spread.center !== undefined ? 'center'
            : this.#frames[side]?.doc ? side
                : this.#frames.left?.doc ? 'left' : 'right'
        this.#render()
        this.#reportLocation(reason)
    }
    #enqueue(task: () => Promise<void>) {
        const result = this.#navigation.then(() => {
            this.#lifecycle.signal.throwIfAborted()
            return task()
        })
        this.#navigation = result.catch(() => undefined)
        return result
    }
    goTo(target: ResolvedNavigationTarget) {
        return this.#enqueue(() => this.#goTo(target))
    }
    async #goTo(target: ResolvedNavigationTarget) {
        const index = this.#spreads.findIndex(spread =>
            spread.left === target.index || spread.right === target.index || spread.center === target.index)
        const spread = this.#spreads[index]
        if (!spread) return
        const side = spread.center === target.index ? 'center' : spread.left === target.index ? 'left' : 'right'
        await this.#goToSpread(index, side, target.select ? 'selection' : 'navigation')
        if (target.select && typeof target.anchor === 'function') {
            const content = this.getContents().find(item => item.index === target.index)
            const doc = content?.doc
            const Range = doc?.defaultView?.Range
            const range = doc && target.anchor(doc)
            if (Range && range instanceof Range) {
                const selection = doc.defaultView?.getSelection()
                selection?.removeAllRanges()
                selection?.addRange(range)
            }
        }
    }
    next() {
        return this.#enqueue(async () => {
            const shown = this.#showSide(this.#rtl ? 'left' : 'right')
            if (!shown) await this.#goToSpread(
                this.#index + 1, this.#rtl ? 'right' : 'left', 'page')
        })
    }
    prev() {
        return this.#enqueue(async () => {
            const shown = this.#showSide(this.#rtl ? 'right' : 'left')
            if (!shown) await this.#goToSpread(
                this.#index - 1, this.#rtl ? 'left' : 'right', 'page')
        })
    }
    get atStart() {
        return this.#index <= 0 && !this.#canShow(this.#rtl ? 'right' : 'left')
    }
    get atEnd() {
        return this.#index >= this.#spreads.length - 1 && !this.#canShow(this.#rtl ? 'left' : 'right')
    }
    getContents(): Content[] {
        return Object.values(this.#frames).flatMap(({ doc, index }) =>
            doc && index !== undefined ? [{ doc, index }] : [])
    }
    destroy() {
        if (this.#lifecycle.signal.aborted) return
        this.#lifecycle.abort(new DOMException('Fixed layout destroyed', 'AbortError'))
        this.#stopObservingResize()
        this.#disposeFrames(this.#frames)
        this.#frames = {}
        this.#root.replaceChildren()
    }
}

customElements.define('epub-fixed-renderer', FixedRenderer)
