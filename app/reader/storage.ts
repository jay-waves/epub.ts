import type {
  ReaderSettings,
  SavedReadingPosition,
} from "./model";
import type { Location } from "./navigation";
import type { ViewerMetadata } from "../platform/types";

export type PositionToSave = Pick<Location, "cfi" | "fraction">;
export type BookStorage = { key: string; metadata: ViewerMetadata };

let pendingPositionWrite = Promise.resolve();

const getBookPositionKey = (bookKey: string) => `reading-position:${bookKey}`;

function updateBookPosition(
  { key, metadata }: BookStorage,
  update: (previous: SavedReadingPosition | undefined) => SavedReadingPosition,
) {
  const result = pendingPositionWrite.then(async () => {
    const positionKey = getBookPositionKey(key);
    await metadata.write(positionKey, update(await metadata.read<SavedReadingPosition>(positionKey)));
  });
  pendingPositionWrite = result.then(() => undefined, () => undefined);
  return result;
}

export async function getSavedPosition({ key, metadata }: BookStorage) {
  await pendingPositionWrite;
  return metadata.read<SavedReadingPosition>(getBookPositionKey(key));
}

export function saveReadingPosition(storage: BookStorage, { cfi, fraction }: PositionToSave) {
  return updateBookPosition(storage, (previous) => ({
    cfi,
    fraction,
    settings: previous?.settings,
  }));
}

export function saveReaderSettings(storage: BookStorage, settings: ReaderSettings) {
  return updateBookPosition(storage, (previous) => ({
    cfi: previous?.cfi,
    fraction: previous?.fraction,
    settings,
  }));
}
