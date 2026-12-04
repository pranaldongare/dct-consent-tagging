import { useCallback, useMemo, useRef, useState } from 'react';
import type { ConsentedListResult } from '../list';
import type { IngestedAsset, ProgressSaveEntry } from '../folder';
import { recheckAssetFiles, type FileHasher, type FileRecheckProblem } from './fileRecheck';
import type { AssetTagState } from '../tagging';
import { buildPersonEligibility, isAssetDone } from '../tagging';
import {
  validateExportWithConsentedList,
  type ValidationFinding,
} from '../validation';
import {
  buildExportSheet,
  detectFilenamePiiWarnings,
  generateUuidV4,
  triggerCsvDownload,
  writeExportSheetToDirectory,
} from './sheetWriter';
import type {
  ReviewCandidate,
  ReviewErrorItem,
  ReviewSummaryMetrics,
  SaveSheetResult,
} from './types';

export interface UseReviewExportInput {
  assets: AssetTagState[];
  consentedList: ConsentedListResult;
  collectionRef: string;
  directoryHandle: FileSystemDirectoryHandle;
  hashingCompleted: boolean;
  recordSave: (entry: ProgressSaveEntry) => Promise<void>;
  /** R-46: the scanned files, checked again on disk before the sheet is written */
  ingestedAssets?: readonly IngestedAsset[];
  /** R-46: called with the files found changed or missing; the save is then blocked */
  onFilesChangedOnDisk?: (problems: FileRecheckProblem[]) => void;
  /** Test seam for the re-check hash */
  recheckHasher?: FileHasher;
}

function sanitizeFindingMessage(
  message: string,
  consentedList: ConsentedListResult
): string {
  let safeMessage = message;
  for (const person of consentedList.people) {
    for (const privateValue of [person.displayName, person.contactHint ?? '']) {
      const value = privateValue.trim();
      if (value) {
        safeMessage = safeMessage.replace(new RegExp(escapeRegExp(value), 'giu'), 'participant');
      }
    }
  }
  return safeMessage;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toReviewItem(
  finding: ValidationFinding,
  index: number,
  source: ReviewErrorItem['source'],
  consentedList: ConsentedListResult
): ReviewErrorItem {
  return {
    key: `${source}-${finding.code}-${finding.line ?? 'none'}-${finding.assetId ?? index}-${index}`,
    code: finding.code,
    message: sanitizeFindingMessage(finding.message, consentedList),
    assetId: finding.assetId,
    line: finding.line,
    source,
  };
}

function contentSignature(rows: ReturnType<typeof buildExportSheet>['rows']): string {
  return JSON.stringify(
    rows.map(({ export_id: _exportId, exported_at: _exportedAt, ...row }) => row)
  );
}

function getMetrics(
  assets: AssetTagState[],
  rowCount: number,
  heldAssetsCount: number,
  notDoneAssetsCount: number,
  unhashedAssetsCount: number
): ReviewSummaryMetrics {
  const countsByType: ReviewSummaryMetrics['countsByType'] = {
    image: 0,
    video: 0,
    audio: 0,
    sensor: 0,
    document: 0,
    other: 0,
  };
  const uniquePeople = new Set<string>();
  let personTagRows = 0;
  for (const asset of assets) {
    countsByType[asset.assetType]++;
    if (asset.state === 'active') {
      personTagRows += asset.personIds.length;
      for (const personId of asset.personIds) uniquePeople.add(personId);
    }
  }
  return {
    totalAssets: assets.length,
    deletedAssets: assets.filter((asset) => asset.state === 'deleted').length,
    exportRowCount: rowCount,
    personTagRows,
    uniquePeopleTagged: uniquePeople.size,
    heldAssetsCount,
    notDoneAssetsCount,
    unhashedAssetsCount,
    countsByType,
  };
}

export function useReviewExport({
  assets,
  consentedList,
  collectionRef,
  directoryHandle,
  hashingCompleted,
  recordSave,
  ingestedAssets,
  onFilesChangedOnDisk,
  recheckHasher,
}: UseReviewExportInput): ReviewCandidate {
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [lastSaved, setLastSaved] = useState<SaveSheetResult | null>(null);
  const lastSavedSignatureRef = useRef<string | null>(null);
  const savedFileNamesRef = useRef<Set<string>>(new Set());

  const sheet = useMemo(
    () => buildExportSheet(assets, consentedList, collectionRef),
    [assets, consentedList, collectionRef]
  );
  const report = useMemo(
    () => validateExportWithConsentedList(consentedList, sheet.csvText, new Date()),
    [consentedList, sheet.csvText]
  );
  const personEligibility = useMemo(() => buildPersonEligibility(consentedList), [consentedList]);
  const notDoneAssets = useMemo(
    () => assets.filter((asset) => !isAssetDone(asset, personEligibility)),
    [assets, personEligibility]
  );
  // R-52: a batch sheet holds only the assets that are done (active ones; deletions go through
  // Corrections)
  const doneAssets = useMemo(
    () =>
      assets.filter(
        (asset) => asset.state === 'active' && isAssetDone(asset, personEligibility)
      ),
    [assets, personEligibility]
  );
  const doneSheet = useMemo(
    () => buildExportSheet(doneAssets, consentedList, collectionRef),
    [doneAssets, consentedList, collectionRef]
  );
  const doneReport = useMemo(
    () =>
      doneAssets.length > 0
        ? validateExportWithConsentedList(consentedList, doneSheet.csvText, new Date())
        : null,
    [consentedList, doneAssets.length, doneSheet.csvText]
  );
  const readinessErrors = useMemo(
    () =>
      notDoneAssets
        .filter((asset) => !report.errors.some((finding) => finding.assetId === asset.assetId))
        .map((asset, index) => ({
          key: `readiness-NOT_DONE-${asset.assetId}-${index}`,
          code: 'NOT_DONE',
          message:
            asset.presenceStatus === 'missing'
              ? 'This file is missing from the folder. Restore it or mark it deleted on the Corrections screen.'
              : asset.presenceStatus === 'changed'
                ? 'This file changed on disk since progress was saved. Review its tags before export.'
                : asset.personIds.length === 0 && asset.bystanderCount > 0
              ? 'A bystander-only asset must be deleted before export.'
              : 'This asset has not been fully reviewed and tagged.',
          assetId: asset.assetId,
          source: 'readiness' as const,
        })),
    [notDoneAssets, report.errors]
  );
  const errors = useMemo(
    () => [
      ...report.errors.map((finding, index) =>
        toReviewItem(finding, index, 'validator', consentedList)
      ),
      ...readinessErrors,
    ],
    [consentedList, readinessErrors, report.errors]
  );
  const warnings = useMemo(
    () =>
      report.warnings.map((finding, index) =>
        toReviewItem(finding, index, 'validator', consentedList)
      ),
    [consentedList, report.warnings]
  );
  const filenameWarnings = useMemo(
    () => detectFilenamePiiWarnings(assets, consentedList),
    [assets, consentedList]
  );
  const metrics = useMemo(
    () =>
      getMetrics(
        assets,
        sheet.rows.length,
        sheet.heldAssets.length,
        notDoneAssets.length,
        sheet.missingHashAssets.length
      ),
    [
      assets,
      notDoneAssets.length,
      sheet.heldAssets.length,
      sheet.missingHashAssets.length,
      sheet.rows.length,
    ]
  );
  const currentSignature = useMemo(() => contentSignature(sheet.rows), [sheet.rows]);
  const doneSignature = useMemo(() => contentSignature(doneSheet.rows), [doneSheet.rows]);
  const lastSavedIsCurrent =
    lastSaved !== null &&
    (lastSavedSignatureRef.current === currentSignature ||
      lastSavedSignatureRef.current === doneSignature);
  const canSave =
    report.errors.length === 0 &&
    notDoneAssets.length === 0 &&
    hashingCompleted &&
    sheet.missingHashAssets.length === 0 &&
    collectionRef.trim().length > 0 &&
    !isSaving;
  const canSaveDone =
    notDoneAssets.length > 0 &&
    doneAssets.length > 0 &&
    doneReport !== null &&
    doneReport.errors.length === 0 &&
    doneSheet.missingHashAssets.length === 0 &&
    collectionRef.trim().length > 0 &&
    !isSaving;
  const canDownload =
    lastSavedIsCurrent ||
    (report.valid &&
      notDoneAssets.length === 0 &&
      hashingCompleted &&
      sheet.missingHashAssets.length === 0 &&
      collectionRef.trim().length > 0);

  const saveSheet = useCallback(async (options?: { doneOnly?: boolean }): Promise<SaveSheetResult> => {
    const doneOnly = options?.doneOnly === true;
    const sourceAssets = doneOnly
      ? assets.filter((asset) => asset.state === 'active' && isAssetDone(asset, personEligibility))
      : assets;
    if (isSaving) {
      return {
        saved: false,
        fileName: '',
        exportId: '',
        savedAt: '',
        csvText: '',
        heldAssets: [],
        error: 'A sheet save is already in progress.',
      };
    }

    setIsSaving(true);
    setSaveError(null);
    let written = false;

    const existingNames = new Set<string>(savedFileNamesRef.current);
    if (typeof directoryHandle.values === 'function') {
      try {
        for await (const entry of directoryHandle.values()) {
          if (entry.kind === 'file') {
            existingNames.add(entry.name);
          }
        }
      } catch {
        // Ignore directory listing failures on restricted/mock handles
      }
    }

    const freshSheet = buildExportSheet(
      sourceAssets,
      consentedList,
      collectionRef,
      new Date(),
      generateUuidV4(),
      existingNames
    );
    const validation = validateExportWithConsentedList(
      consentedList,
      freshSheet.csvText,
      new Date()
    );
    if (
      validation.errors.length > 0 ||
      (doneOnly ? sourceAssets.length === 0 : notDoneAssets.length > 0) ||
      (!doneOnly && !hashingCompleted) ||
      freshSheet.missingHashAssets.length > 0 ||
      !collectionRef.trim()
    ) {
      const error = 'The sheet is not ready to save. Resolve the listed issues and try again.';
      setSaveError(error);
      setIsSaving(false);
      return {
        saved: false,
        fileName: freshSheet.fileName,
        exportId: freshSheet.exportId,
        savedAt: freshSheet.exportedAt,
        csvText: freshSheet.csvText,
        heldAssets: freshSheet.heldAssets,
        error,
      };
    }

    if (ingestedAssets) {
      const byId = new Map(ingestedAssets.map((asset) => [asset.assetId, asset]));
      const sheetAssetIds = new Set(freshSheet.rows.map((row) => row.asset_id));
      const recheck = await recheckAssetFiles(
        sourceAssets.filter((asset) => sheetAssetIds.has(asset.assetId)),
        byId,
        recheckHasher
      );
      if (recheck.problems.length > 0) {
        const changedCount = recheck.problems.filter((p) => p.kind === 'changed').length;
        const missingCount = recheck.problems.length - changedCount;
        const parts = [
          changedCount > 0 ? `${changedCount} changed` : '',
          missingCount > 0 ? `${missingCount} missing` : '',
        ].filter(Boolean);
        const error = `Files changed on disk since they were tagged (${parts.join(', ')}): ${recheck.problems
          .map((p) => p.assetId)
          .join(', ')}. Check their tags, then save again.`;
        onFilesChangedOnDisk?.(recheck.problems);
        setSaveError(error);
        setIsSaving(false);
        return {
          saved: false,
          fileName: freshSheet.fileName,
          exportId: freshSheet.exportId,
          savedAt: freshSheet.exportedAt,
          csvText: freshSheet.csvText,
          heldAssets: freshSheet.heldAssets,
          error,
        };
      }
    }

    try {
      await writeExportSheetToDirectory(
        directoryHandle,
        freshSheet.fileName,
        freshSheet.csvText
      );
      savedFileNamesRef.current.add(freshSheet.fileName);
      written = true;
      const entry: ProgressSaveEntry = {
        export_id: freshSheet.exportId,
        file: freshSheet.fileName,
        saved_at: freshSheet.exportedAt,
        held: freshSheet.heldAssets,
      };
      await recordSave(entry);
      const result: SaveSheetResult = {
        saved: true,
        fileName: freshSheet.fileName,
        exportId: freshSheet.exportId,
        savedAt: freshSheet.exportedAt,
        csvText: freshSheet.csvText,
        heldAssets: freshSheet.heldAssets,
      };
      lastSavedSignatureRef.current = contentSignature(freshSheet.rows);
      setLastSaved(result);
      return result;
    } catch {
      const error = written
        ? 'The sheet was written, but progress could not be updated.'
        : 'Could not write the sheet to the selected collection folder.';
      setSaveError(error);
      if (written) {
        const result: SaveSheetResult = {
          saved: true,
          fileName: freshSheet.fileName,
          exportId: freshSheet.exportId,
          savedAt: freshSheet.exportedAt,
          csvText: freshSheet.csvText,
          heldAssets: freshSheet.heldAssets,
          error,
        };
        lastSavedSignatureRef.current = contentSignature(freshSheet.rows);
        setLastSaved(result);
      }
      return {
        saved: written,
        fileName: freshSheet.fileName,
        exportId: freshSheet.exportId,
        savedAt: freshSheet.exportedAt,
        csvText: freshSheet.csvText,
        heldAssets: freshSheet.heldAssets,
        error,
      };
    } finally {
      setIsSaving(false);
    }
  }, [
    assets,
    collectionRef,
    consentedList,
    directoryHandle,
    hashingCompleted,
    ingestedAssets,
    isSaving,
    notDoneAssets.length,
    onFilesChangedOnDisk,
    personEligibility,
    recheckHasher,
    recordSave,
  ]);

  const downloadCopy = useCallback((): boolean => {
    if (lastSaved && lastSavedIsCurrent) {
      triggerCsvDownload(lastSaved.fileName, lastSaved.csvText);
      return true;
    }
    const downloadSheet = buildExportSheet(assets, consentedList, collectionRef);
    const validation = validateExportWithConsentedList(
      consentedList,
      downloadSheet.csvText,
      new Date()
    );
    if (
      validation.errors.length > 0 ||
      notDoneAssets.length > 0 ||
      !hashingCompleted ||
      downloadSheet.missingHashAssets.length > 0 ||
      !collectionRef.trim()
    ) {
      return false;
    }
    triggerCsvDownload(downloadSheet.fileName, downloadSheet.csvText);
    return true;
  }, [
    assets,
    collectionRef,
    consentedList,
    hashingCompleted,
    lastSaved,
    lastSavedIsCurrent,
    notDoneAssets.length,
  ]);

  return {
    sheet,
    errors,
    warnings,
    metrics,
    canSave,
    canSaveDone,
    doneAssetCount: doneAssets.length,
    canDownload,
    filenameWarnings,
    saveSheet,
    downloadCopy,
    isSaving,
    saveError,
    lastSaved,
  };
}
