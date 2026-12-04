import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  FolderScanResult,
  IngestedAsset,
  AggregateProgress,
  HashManager,
  scanFolder,
  readProgressFile,
  reconcileFolderWithProgress,
  isListDeletionReminderDue,
  moveAsideDamagedProgress,
  createFolderPresence,
  extractCaptureTime,
  getDefaultCaptureTimezone,
  isValidTimezone,
  type FolderPresence,
  readProgressBackup,
  readSavedSheets,
  rebuildProgressFromSheets,
  type ProgressDocument,
  type ReadProgressResult,
} from '../folder';
import {
  ConsentedListResult,
  ListValidationError,
  loadConsentedList,
  evaluateSelectability,
  checkListNotOlder,
} from '../list';
import type { AppPipeline, ProgressRecoveryChoice, ProgressRecoveryOffer } from '../ui/types';

export interface UseAppPipelineOptions {
  workerFactory?: () => Worker;
}

const INITIAL_PROGRESS: AggregateProgress = {
  totalAssets: 0,
  completedAssets: 0,
  totalBytes: 0,
  processedBytes: 0,
  overallPercent: 0,
};

export function useAppPipeline(options?: UseAppPipelineOptions): AppPipeline {
  // Folder state
  const [directoryHandle, setDirectoryHandle] = useState<FileSystemDirectoryHandle | null>(null);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [assets, setAssets] = useState<IngestedAsset[]>([]);
  const [folderScanning, setFolderScanning] = useState(false);
  const [folderWarnings, setFolderWarnings] = useState<string[]>([]);
  const [collectionRef, setCollectionRef] = useState('');
  // R-48: the time zone EXIF capture times are read in, per collection
  const [captureTimezone, setCaptureTimezoneState] = useState<string>(() =>
    getDefaultCaptureTimezone()
  );
  const captureTimezoneRef = useRef(captureTimezone);
  captureTimezoneRef.current = captureTimezone;
  const timezoneRunRef = useRef(0);

  // Resume / Progress file state
  const [detectedProgress, setDetectedProgress] = useState<ProgressDocument | null>(null);
  const [progressReadError, setProgressReadError] = useState<string | null>(null);
  const [progressRecovery, setProgressRecovery] = useState<ProgressRecoveryOffer | null>(null);
  const progressRecoveryRef = useRef<ProgressRecoveryOffer | null>(null);
  // R-47: bumped whenever the progress file on disk is (re)established
  const [progressEpoch, setProgressEpoch] = useState(0);
  // R-47: another DCT tab has this folder open
  const [folderOpenElsewhere, setFolderOpenElsewhere] = useState(false);
  const folderPresenceRef = useRef<FolderPresence | null>(null);
  progressRecoveryRef.current = progressRecovery;

  // Hashing state
  const [hashingProgress, setHashingProgress] = useState<AggregateProgress>(INITIAL_PROGRESS);
  const [hashingCompleted, setHashingCompleted] = useState(false);
  const [assetHashes, setAssetHashes] = useState<Record<string, string>>({});

  // List state
  const [consentedList, setConsentedList] = useState<ConsentedListResult | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listErrors, setListErrors] = useState<ListValidationError[]>([]);
  const [listFileName, setListFileName] = useState<string | null>(null);

  // References
  const hashManagerRef = useRef<HashManager | null>(null);
  const detectedProgressRef = useRef<ProgressDocument | null>(null);
  const consentedListRef = useRef<ConsentedListResult | null>(null);
  const loadedListFileNameRef = useRef<string | null>(null);
  const assetsRef = useRef<IngestedAsset[]>([]);
  const pendingHashesRef = useRef<Record<string, string>>({});
  const hashFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  detectedProgressRef.current = detectedProgress;
  const directoryHandleRef = useRef<FileSystemDirectoryHandle | null>(null);
  directoryHandleRef.current = directoryHandle;
  consentedListRef.current = consentedList;
  assetsRef.current = assets;

  const flushPendingHashes = useCallback(() => {
    if (hashFlushTimerRef.current !== null) {
      clearTimeout(hashFlushTimerRef.current);
      hashFlushTimerRef.current = null;
    }
    const batch = pendingHashesRef.current;
    if (Object.keys(batch).length === 0) {
      return;
    }
    pendingHashesRef.current = {};
    setAssetHashes((prev) => ({ ...prev, ...batch }));
  }, []);

  // R-47: answer other tabs asking whether this tab has their folder open
  useEffect(() => {
    const presence = createFolderPresence(() => directoryHandleRef.current);
    folderPresenceRef.current = presence;
    return () => {
      presence.close();
      folderPresenceRef.current = null;
    };
  }, []);

  // Web Worker cleanup on unmount
  useEffect(() => {
    return () => {
      if (hashFlushTimerRef.current !== null) {
        clearTimeout(hashFlushTimerRef.current);
        hashFlushTimerRef.current = null;
      }
      pendingHashesRef.current = {};
      hashManagerRef.current?.dispose();
      hashManagerRef.current = null;
    };
  }, []);

  // Internal folder ingestion logic
  const ingestFolderHandle = useCallback(
    async (handle: FileSystemDirectoryHandle) => {
      // 1. Dispose any existing worker pool
      if (hashFlushTimerRef.current !== null) {
        clearTimeout(hashFlushTimerRef.current);
        hashFlushTimerRef.current = null;
      }
      pendingHashesRef.current = {};
      if (hashManagerRef.current) {
        hashManagerRef.current.dispose();
        hashManagerRef.current = null;
      }

      setDirectoryHandle(handle);
      setFolderName(handle.name);
      // Default collection_ref straight away, so a name typed while the folder is read is kept
      setCollectionRef((prev) => prev || handle.name);
      setFolderScanning(true);
      setFolderWarnings([]);
      setDetectedProgress(null);
      setProgressReadError(null);
      setProgressRecovery(null);
      setFolderOpenElsewhere(false);
      setHashingCompleted(false);
      setHashingProgress(INITIAL_PROGRESS);
      setAssetHashes({});

      try {
        // R-47: asked of the other tabs while the folder is read
        const openElsewhereCheck =
          folderPresenceRef.current?.isOpenElsewhere(handle) ?? Promise.resolve(false);
        const progressRead = await readProgressFile(handle);
        // R-48: a collection keeps the time zone it was tagged with
        const savedTimezone = progressRead.document?.capture_timezone;
        const timezone =
          savedTimezone && isValidTimezone(savedTimezone)
            ? savedTimezone
            : captureTimezoneRef.current;
        timezoneRunRef.current += 1;
        setCaptureTimezoneState(timezone);
        captureTimezoneRef.current = timezone;
        const scanResult: FolderScanResult = await scanFolder(handle, { timezone });
        setFolderOpenElsewhere(await openElsewhereCheck);

        const loadedProgress = progressRead.document;
        setAssets(scanResult.assets);
        setFolderWarnings(scanResult.warnings);
        setDetectedProgress(loadedProgress);
        setProgressReadError(progressRead.error ?? null);
        // R-44/R-45: a damaged progress file, or sheets without one, can be recovered
        setProgressRecovery(await findProgressRecovery(handle, progressRead));
        setProgressEpoch((epoch) => epoch + 1);

        if (loadedProgress?.collection_ref) {
          setCollectionRef(loadedProgress.collection_ref);
        } else {
          setCollectionRef((prev) => prev || scanResult.folderName);
        }

        setFolderScanning(false);

        // Enforce R-09 if a consented list was loaded BEFORE this folder was opened
        const currentList = consentedListRef.current;
        const staleListError =
          currentList && loadedProgress && currentList.projectId === loadedProgress.project_id
            ? checkListNotOlder(currentList.listGeneratedAt, loadedProgress.list_generated_at)
            : null;
        if (currentList && loadedProgress && currentList.projectId !== loadedProgress.project_id) {
          setConsentedList(null);
          setListErrors([
            {
              code: 'RESUME_MISMATCH',
              message: `This collection was tagged under project ${loadedProgress.project_id}; cannot use a list for ${currentList.projectId}`,
            },
          ]);
        } else if (staleListError) {
          // R-43: the loaded list is older than the one this collection was last tagged with
          setConsentedList(null);
          setListErrors([staleListError]);
        } else if (currentList) {
          // Synchronize participant selectability against collection capture time
          const fallbackProgTime = loadedProgress
            ? Object.values(loadedProgress.assets)[0]?.captured_at
            : undefined;
          const refTime = scanResult.assets[0]?.capturedAt ?? fallbackProgTime;
          if (refTime) {
            setConsentedList((prevList) => {
              if (!prevList) return null;
              let selectableCount = 0;
              const updatedPeople = prevList.people.map((person) => {
                const res = evaluateSelectability(person.isMinor, person.consentExpiresAt, {
                  referenceTime: refTime,
                  listValidUntil: prevList.listValidUntil,
                });
                if (res.isSelectable) {
                  selectableCount++;
                }
                return {
                  ...person,
                  isSelectable: res.isSelectable,
                  nonSelectableReason: res.reason,
                  formattedReason: res.formattedReason,
                };
              });
              return {
                ...prevList,
                people: updatedPeople,
                selectableCount,
              };
            });
          }
        }

        if (scanResult.assets.length === 0) {
          setHashingCompleted(true);
          setHashingProgress({
            totalAssets: 0,
            completedAssets: 0,
            totalBytes: 0,
            processedBytes: 0,
            overallPercent: 100,
          });
          return;
        }

        // 2. Start background worker hashing
        const manager = new HashManager({
          maxConcurrency: 2,
          workerFactory: options?.workerFactory,
          onAggregateProgress: (progress) => {
            setHashingProgress({ ...progress });
          },
        });
        hashManagerRef.current = manager;

        const hashPromises = scanResult.assets.map((asset) => {
          return new Promise<void>((resolve) => {
            const jobId = `job_${asset.assetId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            manager.enqueue({
              jobId,
              assetId: asset.assetId,
              file: asset.file,
              onProgress: (p) => {
                asset.hashProgress = p.percent;
              },
              onDone: ({ sha256 }) => {
                asset.sha256 = sha256;
                asset.hashProgress = 100;
                pendingHashesRef.current[asset.assetId] = sha256;
                if (hashFlushTimerRef.current === null) {
                  hashFlushTimerRef.current = setTimeout(() => {
                    hashFlushTimerRef.current = null;
                    flushPendingHashes();
                  }, 150);
                }
                resolve();
              },
              onError: (err) => {
                setFolderWarnings((prev) => [
                  ...prev,
                  `Failed to hash '${asset.assetId}': ${err.message}`,
                ]);
                resolve();
              },
              onCancelled: () => {
                resolve();
              },
            });
          });
        });

        await Promise.all(hashPromises);

        // Guard against stale completion if another folder was opened
        if (hashManagerRef.current === manager) {
          flushPendingHashes();
          setHashingCompleted(true);
          // Merge the hashes into the current assets: they may have changed since the scan
          // (capture time zone, R-48; files found changed or removed, R-46)
          const scanned = new Map(scanResult.assets.map((a) => [a.assetId, a]));
          setAssets((prev) =>
            prev.map((asset) => {
              const hashed = scanned.get(asset.assetId);
              if (!hashed) return asset;
              return {
                ...asset,
                sha256: asset.sha256 ?? hashed.sha256,
                hashProgress: hashed.hashProgress ?? asset.hashProgress,
              };
            })
          );
        }
      } catch (err) {
        setFolderScanning(false);
        const msg = err instanceof Error ? err.message : String(err);
        setFolderWarnings((prev) => [...prev, `Failed to scan directory: ${msg}`]);
      }
    },
    [flushPendingHashes, options?.workerFactory]
  );

  // Action: Open folder via FSA API
  const openFolder = useCallback(async () => {
    if (typeof window === 'undefined' || !('showDirectoryPicker' in window)) {
      setFolderWarnings((prev) => [
        ...prev,
        'File System Access API is not supported in this browser.',
      ]);
      return;
    }

    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      await ingestFolderHandle(handle);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        // User cancelled folder picker dialog - retain existing state
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      setFolderWarnings((prev) => [...prev, `Folder selection error: ${msg}`]);
    }
  }, [ingestFolderHandle]);

  // Action: Load list from CSV text
  const loadListFromText = useCallback((csvText: string, fileName?: string) => {
    setListLoading(true);
    if (fileName) {
      setListFileName(fileName);
    }

    const activeAssets = assetsRef.current;
    const progress = detectedProgressRef.current;
    const fallbackProgTime = progress
      ? Object.values(progress.assets)[0]?.captured_at
      : undefined;
    const refTime = activeAssets[0]?.capturedAt ?? fallbackProgTime ?? new Date();

    const result = loadConsentedList(csvText, {
      referenceTime: refTime,
      expectedProjectId: progress?.project_id,
      minimumGeneratedAt: progress?.list_generated_at,
    });

    // R-43: also refuse a list older than the one already loaded in this session for the project
    const previousList = consentedListRef.current;
    const sessionStaleError =
      result.success && previousList && previousList.projectId === result.data.projectId
        ? checkListNotOlder(result.data.listGeneratedAt, previousList.listGeneratedAt)
        : null;

    if (sessionStaleError) {
      // Keep the newer list that is already loaded; only report why this one was refused
      setListErrors([sessionStaleError]);
      setListFileName(loadedListFileNameRef.current);
    } else if (result.success) {
      loadedListFileNameRef.current = fileName ?? null;
      setConsentedList(result.data);
      setListErrors([]);
    } else {
      setConsentedList(null); // Refuse whole list
      setListErrors(result.errors);
    }
    setListLoading(false);
  }, []);

  // Action: Load list from File
  const loadListFromFile = useCallback(
    async (file: File) => {
      setListFileName(file.name);
      setListLoading(true);
      try {
        const buffer = await file.arrayBuffer();
        const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
        const text = decoder.decode(buffer);
        loadListFromText(text, file.name);
      } catch (err) {
        setConsentedList(null);
        setListErrors([
          {
            code: 'CSV_PARSE_ERROR',
            message: `Failed to read file: ${err instanceof Error ? err.message : String(err)}`,
          },
        ]);
        setListLoading(false);
      }
    },
    [loadListFromText]
  );

  // Reflect physical deletions from Corrections without re-running full worker pool
  const markFilesDeleted = useCallback((assetIds: string[]) => {
    const removedSet = new Set(assetIds);
    if (removedSet.size === 0) return;

    setAssets((prev) => prev.filter((a) => !removedSet.has(a.assetId)));
    setAssetHashes((prev) => {
      const next = { ...prev };
      for (const id of removedSet) {
        delete next[id];
      }
      return next;
    });
  }, []);

  // Reflect freshly re-hashed redacted asset in pipeline lookup
  const updateRedactedAssetFile = useCallback(
    (assetId: string, file: File, newSha256: string) => {
      setAssets((prev) =>
        prev.map((a) =>
          a.assetId === assetId
            ? {
                ...a,
                file,
                sizeBytes: file.size,
                sha256: newSha256,
                hashProgress: 100,
              }
            : a
        )
      );
      setAssetHashes((prev) => ({ ...prev, [assetId]: newSha256 }));
    },
    []
  );

  // Action: Reset
  // R-44/R-45: the agent's choice for a damaged or missing progress file
  const resolveProgressRecovery = useCallback(async (choice: ProgressRecoveryChoice) => {
    const handle = directoryHandleRef.current;
    if (!handle) return;
    const offer = progressRecoveryRef.current;
    if (!offer) return;
    if (offer.kind === 'damaged') {
      // Keep the damaged file under another name before anything can overwrite it
      await moveAsideDamagedProgress(handle);
    }
    const doc =
      choice === 'backup' ? offer.backup : choice === 'sheets' ? offer.rebuilt : null;
    setDetectedProgress(doc);
    setProgressReadError(null);
    if (doc) {
      setCollectionRef(doc.collection_ref);
      const currentList = consentedListRef.current;
      if (currentList && currentList.projectId !== doc.project_id) {
        setConsentedList(null);
        setListErrors([
          {
            code: 'RESUME_MISMATCH',
            message: `This collection was tagged under project ${doc.project_id}; cannot use a list for ${currentList.projectId}`,
          },
        ]);
      } else if (currentList) {
        const stale = checkListNotOlder(currentList.listGeneratedAt, doc.list_generated_at);
        if (stale) {
          setConsentedList(null);
          setListErrors([stale]);
        }
      }
    }
    setProgressRecovery(null);
    setProgressEpoch((epoch) => epoch + 1);
  }, []);

  // R-48: a new capture time zone re-reads the EXIF capture times of the images
  const setCaptureTimezone = useCallback(async (timezone: string) => {
    if (!isValidTimezone(timezone) || timezone === captureTimezoneRef.current) return;
    captureTimezoneRef.current = timezone;
    setCaptureTimezoneState(timezone);
    const run = ++timezoneRunRef.current;
    const updates = new Map<string, string>();
    for (const asset of assetsRef.current) {
      if (asset.captureTimeSource !== 'exif') continue;
      try {
        const result = await extractCaptureTime(asset.file, asset.assetType, timezone);
        if (result.source === 'exif') updates.set(asset.assetId, result.capturedAt);
      } catch {
        // Keep the time read before
      }
    }
    // A folder opened or another zone chosen meanwhile wins
    if (run !== timezoneRunRef.current || updates.size === 0) return;
    setAssets((prev) =>
      prev.map((asset) => {
        const capturedAt = updates.get(asset.assetId);
        return capturedAt && capturedAt !== asset.capturedAt ? { ...asset, capturedAt } : asset;
      })
    );
  }, []);

  // R-47: the agent chose to work on a folder another tab also has open
  const ignoreFolderOpenElsewhere = useCallback(() => setFolderOpenElsewhere(false), []);

  const resetAll = useCallback(() => {
    if (hashFlushTimerRef.current !== null) {
      clearTimeout(hashFlushTimerRef.current);
      hashFlushTimerRef.current = null;
    }
    pendingHashesRef.current = {};
    hashManagerRef.current?.dispose();
    hashManagerRef.current = null;
    setDirectoryHandle(null);
    setFolderName(null);
    setAssets([]);
    setFolderScanning(false);
    setFolderWarnings([]);
    setCollectionRef('');
    setDetectedProgress(null);
    setProgressReadError(null);
    setProgressRecovery(null);
    setFolderOpenElsewhere(false);
    setHashingProgress(INITIAL_PROGRESS);
    setHashingCompleted(false);
    setAssetHashes({});
    setConsentedList(null);
    setListLoading(false);
    setListErrors([]);
    setListFileName(null);
  }, []);

  const reconciliation = useMemo(() => {
    if (!detectedProgress) return null;
    return reconcileFolderWithProgress(assets, detectedProgress, assetHashes);
  }, [assets, detectedProgress, assetHashes]);

  const listDeletionReminder = useMemo(
    () => isListDeletionReminderDue(detectedProgress),
    [detectedProgress]
  );

  // Derived readiness: Folder scanned (has disk files or resumed progress), no active scan, valid consented list
  const isReadyForTagging = useMemo(() => {
    const hasAssetsOrProgress =
      assets.length > 0 ||
      (detectedProgress !== null && Object.keys(detectedProgress.assets).length > 0);
    return Boolean(
      directoryHandle !== null &&
        hasAssetsOrProgress &&
        !folderScanning &&
        consentedList !== null &&
        // A refused older list (R-43) leaves the newer loaded list usable
        listErrors.every((error) => error.code === 'STALE_LIST') &&
        // R-44: a damaged progress file must be resolved before tagging can write a new one
        progressRecovery?.kind !== 'damaged' &&
        // R-47: another tab has this folder open, until the agent chooses to go on here
        !folderOpenElsewhere
    );
  }, [
    directoryHandle,
    assets.length,
    detectedProgress,
    folderScanning,
    consentedList,
    listErrors,
    progressRecovery,
    folderOpenElsewhere,
  ]);

  return {
    directoryHandle,
    folderName,
    assets,
    folderScanning,
    folderWarnings,
    collectionRef,
    setCollectionRef,
    detectedProgress,
    progressReadError,
    progressRecovery,
    resolveProgressRecovery,
    progressEpoch,
    captureTimezone,
    setCaptureTimezone,
    folderOpenElsewhere,
    ignoreFolderOpenElsewhere,
    reconciliation,
    listDeletionReminder,
    hashingProgress,
    hashingCompleted,
    assetHashes,
    consentedList,
    listLoading,
    listErrors,
    listFileName,
    openFolder,
    openFolderFromHandle: ingestFolderHandle,
    loadListFromFile,
    loadListFromText,
    markFilesDeleted,
    updateRedactedAssetFile,
    resetAll,
    isReadyForTagging,
  };
}

/** What can be offered when the progress file is damaged, or missing while sheets exist. */
async function findProgressRecovery(
  handle: FileSystemDirectoryHandle,
  progressRead: ReadProgressResult
): Promise<ProgressRecoveryOffer | null> {
  const damaged = progressRead.found && !progressRead.document;
  if (!damaged && progressRead.found) return null;
  const [backup, sheets] = await Promise.all([
    damaged ? readProgressBackup(handle) : Promise.resolve(null),
    readSavedSheets(handle),
  ]);
  const rebuild = rebuildProgressFromSheets(sheets);
  if (!damaged && !rebuild.document) return null;
  return {
    kind: damaged ? 'damaged' : 'missing',
    error: progressRead.error ?? null,
    backup,
    rebuilt: rebuild.document,
    usedSheets: rebuild.usedSheets,
    skippedSheets: rebuild.skippedSheets,
  };
}
