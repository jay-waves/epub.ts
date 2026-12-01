/*
 * Per-book Blob resource cache. Entries remain reusable after a section closes,
 * active sections are pinned, and an over-64 MiB cache is reduced to 48 MiB.
 * Clearing the cache revokes every Blob URL.
 */

const MiB = 1024 * 1024

type CacheEntry = {
    url: string
    bytes: number
    parents: Set<string>
    used: number
}

type ResourceCacheOptions = {
    maxBytes?: number
    targetBytes?: number
}

export class ResourceCache {
    #entries = new Map<string, CacheEntry>()
    #pins = new Map<string, number>()
    #children = new Map<string, Set<string>>()
    #totalBytes = 0
    #clock = 0
    readonly maxBytes: number
    readonly targetBytes: number

    constructor({ maxBytes = 64 * MiB, targetBytes = 48 * MiB }: ResourceCacheOptions = {}) {
        this.maxBytes = maxBytes
        this.targetBytes = targetBytes
    }

    get(href: string, parent?: string) {
        const entry = this.#entries.get(href)
        if (!entry) return null
        entry.used = ++this.#clock
        if (parent) this.link(parent, href)
        return entry.url
    }

    add(href: string, blob: Blob, parent?: string) {
        const existing = this.get(href, parent)
        if (existing) return existing

        const entry = {
            url: URL.createObjectURL(blob),
            bytes: blob.size,
            parents: new Set<string>(),
            used: ++this.#clock,
        }
        this.#entries.set(href, entry)
        this.#totalBytes += entry.bytes
        if (parent) this.link(parent, href)
        return entry.url
    }

    link(parent: string, child: string) {
        if (!parent || parent === child) return
        const entry = this.#entries.get(child)
        if (!entry || entry.parents.has(parent)) return

        entry.parents.add(parent)
        const children = this.#children.get(parent)
        if (children) children.add(child)
        else this.#children.set(parent, new Set([child]))
    }

    async acquire(href: string, load: () => Promise<string | null>) {
        // Reserve before awaiting. Another section can finish and trim the cache
        // between publication of a URL and delivery to its caller.
        this.#pins.set(href, (this.#pins.get(href) ?? 0) + 1)
        let url: string | null = null
        try {
            url = await load()
            return url
        } finally {
            if (url) this.#trim()
            else this.release(href)
        }
    }

    release(href: string) {
        const pins = this.#pins.get(href)
        if (!pins) return
        if (pins === 1) this.#pins.delete(href)
        else this.#pins.set(href, pins - 1)
        const entry = this.#entries.get(href)
        if (entry) entry.used = ++this.#clock
        this.#trim()
    }

    discardParent(parent: string) {
        const children = this.#children.get(parent)
        if (!children) return
        for (const child of children) this.#entries.get(child)?.parents.delete(parent)
        this.#children.delete(parent)
        this.#trim()
    }

    clear() {
        for (const { url } of this.#entries.values()) URL.revokeObjectURL(url)
        this.#entries.clear()
        this.#pins.clear()
        this.#children.clear()
        this.#totalBytes = 0
    }

    #trim() {
        if (this.#totalBytes <= this.maxBytes) return

        while (this.#totalBytes > this.targetBytes) {
            const candidate = this.#oldestUnreferencedEntry()
            if (!candidate) return
            this.#delete(candidate)
        }
    }

    #oldestUnreferencedEntry() {
        let candidate: string | null = null
        let oldest = Infinity
        for (const [href, entry] of this.#entries) {
            if (this.#pins.has(href) || entry.parents.size || entry.used >= oldest) continue
            candidate = href
            oldest = entry.used
        }
        return candidate
    }

    #delete(href: string) {
        const entry = this.#entries.get(href)
        if (!entry) return

        URL.revokeObjectURL(entry.url)
        this.#entries.delete(href)
        this.#totalBytes -= entry.bytes

        const children = this.#children.get(href)
        if (!children) return
        for (const child of children) this.#entries.get(child)?.parents.delete(href)
        this.#children.delete(href)
    }
}
