import { loadChromeDocument } from "./chrome";
import { loadLauncherDocument } from "./launcher";
import { browserLocalDocumentCapabilities } from "./browser-files";
import { createBundledReaderProfile, openExternal } from "./shared";
import type { ViewerPlatform } from "./types";

const isLauncher = window.location.hostname === "epub.ts.localhost";
const isExtension = window.location.protocol === "chrome-extension:";

function assetUrl(filename: string) {
  if (isExtension) return chrome.runtime.getURL(filename);
  if (!isLauncher) return new URL(filename, document.baseURI).href;
  const url = new URL(filename, window.location.origin);
  url.searchParams.set("v", `${__EPUB_TS_VERSION__}-${__EPUB_TS_BUILD_TIME__}`);
  return url.href;
}

export const platform: ViewerPlatform = {
  ...browserLocalDocumentCapabilities,
  openExternal,
  logoUrl: assetUrl("logo.png"),
  readerProfile: {
    ...createBundledReaderProfile(assetUrl),
    lineHeightOffset: isExtension || isLauncher ? 0 : 0.1,
  },
  loadInitialDocument: isExtension ? loadChromeDocument : isLauncher ? loadLauncherDocument : () => undefined,
};
