import type { ReaderAnnotation } from "../epub/annotation";

type EpubFileWriter =
  | { save(blob: Blob): Promise<boolean>; canOverwriteSource?: boolean }
  | { saveAnnotations(highlights: readonly ReaderAnnotation[]): Promise<boolean> };

/**
 * Cross-platform reference to the EPUB currently being edited.
 *
 * Browser platforms back this with a persisted FileSystemFileHandle (acquired
 * lazily when necessary), while epub.ts backs it with the daemon document
 * capability.
 */
export interface EpubFileHandle {
  prepareWrite(): Promise<EpubFileWriter | null>;
}

export interface PlatformDocument {
  readonly input: File | string;
  readonly name: string;
  readonly sourceLabel: string;
  readonly fileHandle: EpubFileHandle;
  readonly metadata: ViewerMetadata;
}

export interface ViewerMetadata {
  read<Value>(key: string): Promise<Value | undefined>;
  write<Value>(key: string, value: Value): Promise<void>;
}

export interface ReaderProfile {
  readonly defaultFontSize: number;
  readonly latinFontUrl: string;
  readonly latinFontFormat: string;
  readonly latinItalicFontUrl: string;
  readonly latinItalicFontFormat: string;
  readonly mathFontUrl: string;
  readonly monoFontUrl: string;
  readonly monoFontFormat: string;
  readonly monoFontWeight: string;
  readonly lineHeightOffset: number;
}

export interface ViewerPlatform {
  readonly logoUrl: string;
  readonly readerProfile: ReaderProfile;
  loadInitialDocument(): Promise<PlatformDocument> | undefined;
  openLocalDocument(file: File): PlatformDocument;
  pickLocalDocument?(): Promise<PlatformDocument | undefined>;
  openExternal(url: string): void;
}

export type AiConfig = { model: string; baseUrl: string; apiKeyConfigured: boolean; rememberApiKey: boolean; prompt: string; totalTokens: number };
export type AiConfigUpdate = Partial<Omit<AiConfig, "apiKeyConfigured" | "totalTokens">> & { apiKey?: string; reset?: boolean };
export type AiMessage = { role: "user" | "assistant"; content: string };
export type AiRequest = { text: string; history?: AiMessage[]; task?: "translate" };
export type RequestAi = (request: AiRequest, signal?: AbortSignal, onText?: (text: string) => void) => Promise<string>;
