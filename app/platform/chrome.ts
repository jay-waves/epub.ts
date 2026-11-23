import { BrowserEpubFileHandle, browserMetadata } from "./browser-files";

function getFileName(url: URL) {
  try {
    return decodeURIComponent(url.pathname.split("/").at(-1) || "book.epub");
  } catch {
    return "book.epub";
  }
}

export function loadChromeDocument() {
  const source = new URLSearchParams(window.location.search).get("src");
  if (!source) return;
  return (async () => {
    const url = new URL(source);
    if (url.protocol === "file:" && !await chrome.extension.isAllowedFileSchemeAccess()) {
      throw new Error("File URL access is disabled. Enable 'Allow access to file URLs' for this extension.");
    }
    const sourceUrl = url.href;
    const name = getFileName(url);
    return {
      input: sourceUrl,
      name,
      sourceLabel: sourceUrl,
      fileHandle: new BrowserEpubFileHandle(name, sourceUrl),
      metadata: browserMetadata,
    };
  })();
}
