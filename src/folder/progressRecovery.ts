/**
 * Keeping `.dct-progress.json` recoverable (R-44, R-45).
 *
 * - Before each write, the current progress file is copied to `.dct-progress.bak.json` if it is a
 *   valid progress document, so a file damaged later can be restored from the last good copy.
 * - A damaged progress file is never overwritten silently: the agent chooses to restore the
 *   backup, rebuild from the saved sheets, or start fresh, and the damaged file is first kept
 *   aside as `.dct-progress.damaged-<UTC timestamp>.json`.
 * - Tags can be rebuilt from the sheets saved in the folder (`asset_export_*.csv`): later sheets
 *   replace an asset's rows from earlier ones, as the data contract has it.
 *
 * Every file written here holds identifiers only, like the progress file itself (R-22).
 */
import Papa from 'papaparse';
import {
  PROGRESS_FILE_NAME,
  type ProgressAssetEntry,
  type ProgressDocument,
  type ProgressSaveEntry,
} from './progressWriter';
import { parseProgressJson } from './progressReader';
import { readFileTextSafe } from './fsHelpers';
import type { AssetType } from './types';

export const PROGRESS_BACKUP_FILE_NAME = '.dct-progress.bak.json';
const SHEET_NAME_RE = /^asset_export_.+\.csv$/;
const ASSET_TYPES: ReadonlySet<string> = new Set([
  'image',
  'video',
  'audio',
  'sensor',
  'document',
  'other',
]);
const SHEET_COLUMNS = [
  'export_id',
  'exported_at',
  'collection_ref',
  'project_id',
  'asset_id',
  'asset_type',
  'captured_at',
  'content_sha256',
  'row_type',
  'person_id',
  'consent_id',
  'bystander_count',
] as const;

async function readText(
  directoryHandle: FileSystemDirectoryHandle,
  fileName: string
): Promise<string | null> {
  try {
    const handle = await directoryHandle.getFileHandle(fileName, { create: false });
    return await readFileTextSafe(await handle.getFile());
  } catch {
    return null;
  }
}

async function writeText(
  directoryHandle: FileSystemDirectoryHandle,
  fileName: string,
  text: string
): Promise<void> {
  const handle = await directoryHandle.getFileHandle(fileName, { create: true });
  const writable = await handle.createWritable();
  await writable.write(text);
  await writable.close();
}

/**
 * Copies the current progress file to the backup, only if it is a valid progress document, so a
 * damaged file never replaces a good backup. Failures are ignored: the backup is a safety net and
 * must not stop the progress file itself from being written.
 */
export async function backupCurrentProgress(
  directoryHandle: FileSystemDirectoryHandle
): Promise<boolean> {
  if (typeof directoryHandle.getFileHandle !== 'function') return false;
  const current = await readText(directoryHandle, PROGRESS_FILE_NAME);
  if (!current || !parseProgressJson(current).document) return false;
  try {
    await writeText(directoryHandle, PROGRESS_BACKUP_FILE_NAME, current);
    return true;
  } catch {
    return false;
  }
}

export async function readProgressBackup(
  directoryHandle: FileSystemDirectoryHandle
): Promise<ProgressDocument | null> {
  if (typeof directoryHandle.getFileHandle !== 'function') return null;
  const text = await readText(directoryHandle, PROGRESS_BACKUP_FILE_NAME);
  return text ? parseProgressJson(text).document : null;
}

export function damagedProgressFileName(now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `.dct-progress.damaged-${stamp}.json`;
}

/**
 * Keeps a damaged progress file under a new name and removes the original, so that the next
 * progress write cannot destroy it. Returns the new name, or null when there was nothing to move.
 */
export async function moveAsideDamagedProgress(
  directoryHandle: FileSystemDirectoryHandle,
  now: Date = new Date()
): Promise<string | null> {
  if (typeof directoryHandle.getFileHandle !== 'function') return null;
  let bytes: ArrayBuffer;
  try {
    const handle = await directoryHandle.getFileHandle(PROGRESS_FILE_NAME, { create: false });
    const file = await handle.getFile();
    bytes =
      typeof file.arrayBuffer === 'function'
        ? await file.arrayBuffer()
        : new TextEncoder().encode(await readFileTextSafe(file)).buffer;
  } catch {
    return null;
  }
  const name = damagedProgressFileName(now);
  const target = await directoryHandle.getFileHandle(name, { create: true });
  const writable = await target.createWritable();
  await writable.write(new Uint8Array(bytes));
  await writable.close();
  if (typeof directoryHandle.removeEntry === 'function') {
    await directoryHandle.removeEntry(PROGRESS_FILE_NAME);
  }
  return name;
}

export interface SavedSheetFile {
  fileName: string;
  text: string;
}

/** The sheets saved at the top of the collection folder, by name. */
export async function readSavedSheets(
  directoryHandle: FileSystemDirectoryHandle
): Promise<SavedSheetFile[]> {
  const sheets: SavedSheetFile[] = [];
  if (typeof directoryHandle.values !== 'function') return sheets;
  try {
    for await (const entry of directoryHandle.values()) {
      if (entry.kind !== 'file' || !SHEET_NAME_RE.test(entry.name)) continue;
      try {
        const file = await (entry as FileSystemFileHandle).getFile();
        sheets.push({ fileName: entry.name, text: await readFileTextSafe(file) });
      } catch {
        // An unreadable sheet is skipped; the rebuild reports what it used
      }
    }
  } catch {
    return sheets;
  }
  return sheets.sort((a, b) => a.fileName.localeCompare(b.fileName));
}

export interface SheetRebuildResult {
  document: ProgressDocument | null;
  usedSheets: string[];
  skippedSheets: { fileName: string; reason: string }[];
}

interface ParsedSheet {
  fileName: string;
  exportId: string;
  exportedAt: string;
  collectionRef: string;
  projectId: string;
  rows: Record<string, string>[];
}

function parseSheet(sheet: SavedSheetFile): ParsedSheet | string {
  const parsed = Papa.parse<Record<string, string>>(sheet.text.replace(/^\uFEFF/, ''), {
    header: true,
    skipEmptyLines: true,
  });
  const fields = parsed.meta.fields ?? [];
  const missing = SHEET_COLUMNS.filter((c) => !fields.includes(c));
  if (missing.length > 0) return `missing columns: ${missing.join(', ')}`;
  const rows = parsed.data;
  const first = rows[0];
  if (!first) return 'no rows';
  const header = (key: 'export_id' | 'exported_at' | 'collection_ref' | 'project_id') =>
    (first[key] ?? '').trim();
  for (const row of rows) {
    for (const key of ['export_id', 'exported_at', 'collection_ref', 'project_id'] as const) {
      if ((row[key] ?? '').trim() !== header(key)) return `${key} differs between rows`;
    }
  }
  if (Number.isNaN(Date.parse(header('exported_at')))) return 'exported_at is not a timestamp';
  return {
    fileName: sheet.fileName,
    exportId: header('export_id'),
    exportedAt: header('exported_at'),
    collectionRef: header('collection_ref'),
    projectId: header('project_id'),
    rows,
  };
}

function assetEntryFromRows(rows: Record<string, string>[]): ProgressAssetEntry | string {
  const first = rows[0]!;
  const assetType = (first.asset_type ?? '').trim();
  if (!ASSET_TYPES.has(assetType)) return `unknown asset_type '${assetType}'`;
  const sha = (first.content_sha256 ?? '').trim();
  const entry: ProgressAssetEntry = {
    sha256: sha || null,
    captured_at: (first.captured_at ?? '').trim(),
    // The sheet does not say where the time came from; the folder scan supplies it on resume.
    captured_at_source: 'file_modified',
    asset_type: assetType as AssetType,
    person_ids: [],
    bystander_count: 0,
    no_person: false,
    // A saved asset was done, so any media in it had been reviewed.
    reviewed_to_end: true,
    external_review_confirmed: false,
    state: 'active',
  };
  for (const row of rows) {
    const rowType = (row.row_type ?? '').trim();
    if (rowType === 'person') {
      const personId = (row.person_id ?? '').trim();
      if (personId && !entry.person_ids.includes(personId)) entry.person_ids.push(personId);
    } else if (rowType === 'bystander') {
      const count = Number.parseInt((row.bystander_count ?? '').trim(), 10);
      if (Number.isFinite(count) && count > 0) entry.bystander_count = Math.min(20, count);
    } else if (rowType === 'no_person') {
      entry.no_person = true;
    } else if (rowType === 'deleted') {
      entry.state = 'deleted';
    } else {
      return `unknown row_type '${rowType}'`;
    }
  }
  return entry;
}

/**
 * Rebuilds a progress document from saved sheets (R-45). Sheets are applied oldest first by
 * `exported_at`; each asset's rows in a later sheet replace its earlier state, as correction sheets
 * do. Only sheets for the newest sheet's project are used. `list_generated_at` is unknown and left
 * empty: the next list loaded sets it.
 */
export function rebuildProgressFromSheets(sheets: SavedSheetFile[]): SheetRebuildResult {
  const skippedSheets: { fileName: string; reason: string }[] = [];
  const parsed: ParsedSheet[] = [];
  for (const sheet of sheets) {
    const result = parseSheet(sheet);
    if (typeof result === 'string') skippedSheets.push({ fileName: sheet.fileName, reason: result });
    else parsed.push(result);
  }
  parsed.sort(
    (a, b) => Date.parse(a.exportedAt) - Date.parse(b.exportedAt) || a.fileName.localeCompare(b.fileName)
  );
  const newest = parsed[parsed.length - 1];
  if (!newest) return { document: null, usedSheets: [], skippedSheets };

  const assets: Record<string, ProgressAssetEntry> = {};
  const saves: ProgressSaveEntry[] = [];
  const usedSheets: string[] = [];
  for (const sheet of parsed) {
    if (sheet.projectId !== newest.projectId) {
      skippedSheets.push({ fileName: sheet.fileName, reason: 'another project' });
      continue;
    }
    const byAsset = new Map<string, Record<string, string>[]>();
    for (const row of sheet.rows) {
      const assetId = (row.asset_id ?? '').trim();
      if (!assetId) continue;
      const list = byAsset.get(assetId) ?? [];
      list.push(row);
      byAsset.set(assetId, list);
    }
    const next: Record<string, ProgressAssetEntry> = {};
    let failure: string | null = null;
    for (const [assetId, rows] of byAsset) {
      const entry = assetEntryFromRows(rows);
      if (typeof entry === 'string') {
        failure = `${assetId}: ${entry}`;
        break;
      }
      next[assetId] = entry;
    }
    if (failure) {
      skippedSheets.push({ fileName: sheet.fileName, reason: failure });
      continue;
    }
    Object.assign(assets, next);
    saves.push({
      export_id: sheet.exportId,
      file: sheet.fileName,
      saved_at: sheet.exportedAt,
      held: Object.entries(next)
        .filter(([, entry]) => entry.bystander_count > 0 && entry.state === 'active')
        .map(([assetId]) => assetId),
    });
    usedSheets.push(sheet.fileName);
  }

  if (usedSheets.length === 0) return { document: null, usedSheets, skippedSheets };
  return {
    document: {
      format: 'dct.progress',
      format_version: 1,
      collection_ref: newest.collectionRef,
      project_id: newest.projectId,
      list_generated_at: '',
      assets,
      saves,
    },
    usedSheets,
    skippedSheets,
  };
}
