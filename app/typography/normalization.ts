import { rewritePublisherFontFamilies } from "./font-family";

/** Normalizes stylesheet declarations before iframe layout. */
export function normalizePublicationCss(css: string) {
  return rewritePublisherFontFamilies(css).replace(/(?<=[{\s;])-epub-/giu, "");
}
