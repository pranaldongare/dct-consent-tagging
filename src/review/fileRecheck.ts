/**
 * R-46: before a sheet is written, every file going into it is checked again on disk.
 *
 * A file whose size or last-modified time differs from the one scanned is hashed again; if the
 * SHA-256 differs from the one the tags were made against, or the file is gone, the save is blocked
 * and the asset is flagged (*changed — check tags* or *missing*). A file that was only touched
 * (same bytes, new time) passes.
 */
import { StreamingSha256 } from '../folder';
import type { IngestedAsset } from '../folder';
import type { AssetTagState } from '../tagging';

const CHUNK_BYTES = 8 * 1024 * 1024;

export type FileRecheckProblem =
  | { assetId: string; kind: 'missing' }
  | { assetId: string; kind: 'changed'; file: File; sha256: string; previousSha256: string | null };

export interface FileRecheckResult {
  problems: FileRecheckProblem[];
  checkedCount: number;
  rehashedCount: number;
}

export type FileHasher = (file: Blob) => Promise<string>;

export const hashBlobSha256: FileHasher = async (file) => {
  const hasher = new StreamingSha256();
  for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
    const chunk = await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer();
    hasher.update(new Uint8Array(chunk));
  }
  return hasher.digest();
};

/** Checks the active, present assets against the files on disk. */
export async function recheckAssetFiles(
  assets: readonly AssetTagState[],
  ingested: ReadonlyMap<string, Pick<IngestedAsset, 'file' | 'handle'>>,
  hash: FileHasher = hashBlobSha256
): Promise<FileRecheckResult> {
  const problems: FileRecheckProblem[] = [];
  let checkedCount = 0;
  let rehashedCount = 0;
  for (const asset of assets) {
    if (asset.state !== 'active' || asset.presenceStatus === 'missing') continue;
    const source = ingested.get(asset.assetId);
    if (!source || typeof source.handle?.getFile !== 'function') continue;
    checkedCount += 1;
    let current: File;
    try {
      current = await source.handle.getFile();
    } catch {
      problems.push({ assetId: asset.assetId, kind: 'missing' });
      continue;
    }
    if (current.size === source.file.size && current.lastModified === source.file.lastModified) {
      continue;
    }
    rehashedCount += 1;
    let sha256: string;
    try {
      sha256 = await hash(current);
    } catch {
      // Unreadable now (moved, locked, replaced mid-read): treat as missing until rescanned
      problems.push({ assetId: asset.assetId, kind: 'missing' });
      continue;
    }
    if (sha256 !== asset.sha256) {
      problems.push({
        assetId: asset.assetId,
        kind: 'changed',
        file: current,
        sha256,
        previousSha256: asset.sha256 ?? null,
      });
    }
  }
  return { problems, checkedCount, rehashedCount };
}
