type SelectionOptions = {
    signal: AbortSignal
    visibleRange: () => Range | undefined
    follow: (target: Element | Range) => void
    turn: (direction: -1 | 1) => void
}

/** Follow a selection only for as long as its originating gesture and frame live. */
export function bindPaginatedSelection(doc: Document, options: SelectionOptions) {
    const { signal } = options
    let pointer: number | undefined
    let keyboard = false
    let timeout: number | undefined
    let frame: number | undefined

    function cancelPointer() {
        pointer = undefined
        clearTimeout(timeout)
    }
    function cancel() {
        keyboard = false
        cancelPointer()
        if (frame !== undefined) cancelAnimationFrame(frame)
    }
    function followPointer() {
        const sel = doc.getSelection()
        if (pointer === undefined || !sel?.rangeCount || sel.isCollapsed) return
        const visible = options.visibleRange()
        if (!visible) return
        const range = sel.getRangeAt(0)
        if (sel.direction === 'backward') {
            if (range.compareBoundaryPoints(Range.START_TO_START, visible) < 0) options.turn(-1)
        } else if (range.compareBoundaryPoints(Range.END_TO_END, visible) > 0) options.turn(1)
    }
    doc.addEventListener('pointerdown', event => {
        cancelPointer()
        if (event.isPrimary && event.button === 0 && !event.ctrlKey) pointer = event.pointerId
    }, { signal })
    doc.addEventListener('pointerup', cancelPointer, { signal })
    doc.addEventListener('pointercancel', cancelPointer, { signal })
    doc.addEventListener('contextmenu', cancelPointer, { signal })
    doc.defaultView?.addEventListener('blur', cancel, { signal })
    doc.addEventListener('keydown', () => { keyboard = true }, { signal })
    doc.addEventListener('keyup', () => { keyboard = false }, { signal })
    doc.addEventListener('selectionchange', () => {
        clearTimeout(timeout)
        const sel = doc.getSelection()
        if (!sel?.rangeCount) return
        if (pointer !== undefined && !sel.isCollapsed) {
            timeout = setTimeout(followPointer, 700)
        } else if (keyboard) {
            const range = sel.getRangeAt(0).cloneRange()
            range.collapse(sel.direction === 'backward')
            options.follow(range)
        }
    }, { signal })
    doc.addEventListener('focusin', event => {
        const target = event.target as Element | null
        if (target?.nodeType !== Node.ELEMENT_NODE) return
        // WebKit updates focus geometry on the next frame.
        if (frame !== undefined) cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => {
            if (doc.activeElement === target) options.follow(target)
        })
    }, { signal })
    signal.addEventListener('abort', cancel, { once: true })
}
