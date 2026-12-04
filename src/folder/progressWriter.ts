import type { AssetType, CaptureTimeSource } from './types';
import { backupCurrentProgress } from './progressRecovery';
import { readFileTextSafe } from './fsHelpers';

export const PROGRESS_FILE_NAME = '.dct-progress.json';
export const PROGRESS_TEMP_FILE_NAME = '.dct-progress.json.tmp';

export type ProgressCaptureSource = 'exif' | 'media_header' | 'file_modified';

export interface ProgressAssetEntry {
  sha256: string | null;
  captured_at: string;
  captured_at_source: ProgressCaptureSource;
  asset_type: AssetType;
  person_ids: string[];
  bystander_count: number;
  no_person: boolean;
  reviewed_to_end: boolean;
  external_review_confirmed: boolean;
  state: 'active' | 'deleted';
}

export interface ProgressSaveEntry {
  export_id: string;
  file: string;
  saved_at: string;
  held: string[];
}

export interface ProgressDocument {
  format: 'dct.progress';
  format_version: 1;
  collection_ref: string;
  project_id: string;
  list_generated_at: string;
  /** R-48: IANA time zone EXIF capture times were read in; absent in older files */
  capture_timezone?: string;
  assets: Record<string, ProgressAssetEntry>;
  saves: ProgressSaveEntry[];
}

export interface ProgressAssetInput {
  assetId: string;
  sha256?: string;
  capturedAt: string;
  captureTimeSource: CaptureTimeSource;
  assetType: AssetType;
  personIds: string[];
  bystanderCount: number;
  noPerson: boolean;
  reviewedToEnd: boolean;
  externalReviewConfirmed: boolean;
  state: 'active' | 'deleted';
}

export interface BuildProgressInput {
  collectionRef: string;
  projectId: string;
  listGeneratedAt: string;
  assets: ProgressAssetInput[];
  saves?: ProgressSaveEntry[];
  captureTimezone?: string;
}

interface FileSystemFileHandleWithMove extends FileSystemFileHandle {
  move?: (newName: string) => Promise<void>;
}

export function toProgressCaptureSource(source: CaptureTimeSource): ProgressCaptureSource {
  switch (source) {
    case 'exif':
      return 'exif';
    case 'mp4box':
      return 'media_header';
    case 'last_modified':
      return 'file_modified';
  }
}

/**
 * Builds the in-folder `.dct-progress.json` document containing identifiers ONLY.
 * Structural privacy invariant (AGENTS.md Rule 8): participant display names and
 * contact hints are never accepted or written here.
 */
export function buildProgressDocument(input: BuildProgressInput): ProgressDocument {
  const assetsRecord: Record<string, ProgressAssetEntry> = {};

  for (const asset of input.assets) {
    assetsRecord[asset.assetId] = {
      sha256: asset.sha256 ?? null,
      captured_at: asset.capturedAt,
      captured_at_source: toProgressCaptureSource(asset.captureTimeSource),
      asset_type: asset.assetType,
      person_ids: [...asset.personIds],
      bystander_count: asset.bystanderCount,
      no_person: asset.noPerson,
      reviewed_to_end: asset.reviewedToEnd,
      external_review_confirmed: asset.externalReviewConfirmed,
      state: asset.state,
    };
  }

  return {
    format: 'dct.progress',
    format_version: 1,
    collection_ref: input.collectionRef,
    project_id: input.projectId,
    list_generated_at: input.listGeneratedAt,
    ...(input.captureTimezone ? { capture_timezone: input.captureTimezone } : {}),
    assets: assetsRecord,
    saves: input.saves ? [...input.saves] : [],
  };
}

export interface WriteProgressResult {
  written: boolean;
  error?: string;
  /** R-47: the progress file was changed by another window or program; nothing was written */
  conflict?: boolean;
}

export const PROGRESS_CONFLICT_MESSAGE =
  'The progress file was changed by another window or program. Auto-save has stopped so that ' +
  'neither copy is overwritten. Close the other window, then open the folder again.';

/** The progress file's text as it is now on disk, or null when there is none. */
export async function readProgressFileText(
  directoryHandle: FileSystemDirectoryHandle
): Promise<string | null> {
  if (typeof directoryHandle.getFileHandle !== 'function') return null;
  try {
    const handle = await directoryHandle.getFileHandle(PROGRESS_FILE_NAME, { create: false });
    return await readFileTextSafe(await handle.getFile());
  } catch {
    return null;
  }
}

/**
 * Writes the progress file atomically (write temp file then rename/replace target).
 */
export async function writeProgressFile(
  directoryHandle: FileSystemDirectoryHandle,
  document: ProgressDocument
): Promise<WriteProgressResult> {
  if (typeof directoryHandle.getFileHandle !== 'function') {
    return { written: false, error: 'Directory handle does not support getFileHandle' };
  }

  const serialized = JSON.stringify(document, null, 2);

  let movedToTarget = false;
  let tmpCreated = false;

  try {
    // 0. Keep the last good progress file as .dct-progress.bak.json (R-44)
    await backupCurrentProgress(directoryHandle);

    // 1. Write to temporary file first
    const tmpHandle = (await directoryHandle.getFileHandle(PROGRESS_TEMP_FILE_NAME, {
      create: true,
    })) as FileSystemFileHandleWithMove;
    tmpCreated = true;

    if (typeof tmpHandle.createWritable !== 'function') {
      return { written: false, error: 'File handle does not support createWritable' };
    }

    const tmpWritable = await tmpHandle.createWritable();
    await tmpWritable.write(serialized);
    await tmpWritable.close();

    // 2. Rename atomically if move() is supported by browser/handle
    if (typeof tmpHandle.move === 'function') {
      try {
        await tmpHandle.move(PROGRESS_FILE_NAME);
        movedToTarget = true;
        return { written: true };
      } catch {
        // Fallback below if handle.move() fails on local FSA mount
      }
    }

    // 3. Fallback: write final target file directly and clean up temp file
    const targetHandle = await directoryHandle.getFileHandle(PROGRESS_FILE_NAME, {
      create: true,
    });
    const targetWritable = await targetHandle.createWritable();
    await targetWritable.write(serialized);
    await targetWritable.close();

    return { written: true };
  } catch (err) {
    return {
      written: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (tmpCreated && !movedToTarget && typeof directoryHandle.removeEntry === 'function') {
      try {
        await directoryHandle.removeEntry(PROGRESS_TEMP_FILE_NAME);
      } catch {
        // Ignore cleanup failures
      }
    }
  }
}

export interface DebouncedProgressSaver {
  schedule: (directoryHandle: FileSystemDirectoryHandle, document: ProgressDocument) => void;
  flush: () => Promise<WriteProgressResult | null>;
  cancel: () => void;
  /**
   * R-47: records the progress file as it is now, so that each later write first checks nobody
   * else has changed it. Clears a stop from an earlier conflict.
   */
  captureBaseline: (directoryHandle: FileSystemDirectoryHandle) => Promise<void>;
}

export function createDebouncedProgressSaver(
  delayMs: number = 1000,
  onResult?: (result: WriteProgressResult) => void
): DebouncedProgressSaver {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { handle: FileSystemDirectoryHandle; doc: ProgressDocument } | null = null;
  let activeWrite: Promise<WriteProgressResult | null> | null = null;
  // undefined: not known, so not checked; null: no progress file
  let baseline: string | null | undefined;
  let baselineReady: Promise<void> = Promise.resolve();
  let stopped = false;

  const executeWrite = (): Promise<WriteProgressResult | null> => {
    const prevWrite = activeWrite;
    const run = async (): Promise<WriteProgressResult | null> => {
      // Taken now: a baseline captured later waits for this write, so must not be awaited here
      const ready = baselineReady;
      if (prevWrite) {
        await prevWrite;
      }
      if (!pending) {
        return null;
      }
      const { handle, doc } = pending;
      pending = null;
      await ready;
      if (!stopped && baseline !== undefined) {
        const current = await readProgressFileText(handle);
        if (current !== baseline) stopped = true;
      }
      if (stopped) {
        const conflict: WriteProgressResult = {
          written: false,
          conflict: true,
          error: PROGRESS_CONFLICT_MESSAGE,
        };
        onResult?.(conflict);
        return conflict;
      }
      const result = await writeProgressFile(handle, doc);
      if (result.written && baseline !== undefined) {
        // What was written, read back, so a later check compares like with like
        baseline = await readProgressFileText(handle);
      }
      onResult?.(result);
      return result;
    };

    const current = run().finally(() => {
      if (activeWrite === current) {
        activeWrite = null;
      }
    });
    activeWrite = current;
    return current;
  };

  return {
    schedule(directoryHandle: FileSystemDirectoryHandle, document: ProgressDocument) {
      pending = { handle: directoryHandle, doc: document };
      if (timer !== null) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => {
        timer = null;
        void executeWrite();
      }, delayMs);
    },
    async flush() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (!pending && activeWrite) {
        return activeWrite;
      }
      return executeWrite();
    },
    cancel() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pending = null;
    },
    captureBaseline(directoryHandle: FileSystemDirectoryHandle) {
      const previousWrite = activeWrite;
      baselineReady = (async () => {
        if (previousWrite) await previousWrite;
        baseline = await readProgressFileText(directoryHandle);
        stopped = false;
      })();
      return baselineReady;
    },
  };
}
