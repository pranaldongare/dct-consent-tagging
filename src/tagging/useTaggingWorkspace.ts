import { useReducer, useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  buildProgressDocument,
  createDebouncedProgressSaver,
  type IngestedAsset,
  type ProgressDocument,
  type ProgressSaveEntry,
} from '../folder';
import type { ConsentedListResult } from '../list';
import {
  INITIAL_TAGGING_WORKSPACE_STATE,
  taggingReducer,
  type TaggingAction,
  type IneligibleTagReset,
} from './reducer';
import {
  buildPersonEligibility,
  computeWorkspaceStats,
  filterWorkspaceAssets,
  getIneligiblePersonIds,
  type PersonEligibility,
} from './selectors';
import type {
  AssetTagState,
  TaggingWorkspaceState,
  WorkspaceStats,
} from './types';

export interface UseTaggingWorkspaceInput {
  directoryHandle: FileSystemDirectoryHandle | null;
  assets: IngestedAsset[];
  assetHashes: Record<string, string>;
  consentedList: ConsentedListResult | null;
  collectionRef: string;
  initialProgress?: ProgressDocument | null;
  /** Changes whenever the progress file on disk is (re)established: folder opened, recovery chosen */
  progressEpoch?: number;
  /** R-48: recorded in the progress file */
  captureTimezone?: string;
}

export type ProgressSaveStatus = 'idle' | 'saving' | 'saved' | 'error' | 'conflict';

export interface TaggingWorkspaceController {
  state: TaggingWorkspaceState;
  dispatch: React.Dispatch<TaggingAction>;
  filteredAssets: AssetTagState[];
  activeAsset: AssetTagState | null;
  activeIngestedAsset: IngestedAsset | null;
  stats: WorkspaceStats;
  /** person_ids on the loaded consented list; undefined while no list is loaded */
  personEligibility: PersonEligibility | undefined;
  /** Assets whose tagged people include someone no longer on the loaded list */
  ineligibleResets: IneligibleTagReset[];
  /** Remove those tags and count each removed person as a bystander; all assets when omitted */
  resetIneligibleTags: (assetIds?: string[]) => void;
  fileLookup: Map<string, File>;
  saves: ProgressSaveEntry[];
  saveStatus: ProgressSaveStatus;
  lastSaveError: string | null;
  flushProgress: () => Promise<void>;
  recordSave: (
    entry: ProgressSaveEntry,
    assetsOverride?: AssetTagState[]
  ) => Promise<void>;
}

export function useTaggingWorkspace({
  directoryHandle,
  assets,
  assetHashes,
  consentedList,
  collectionRef,
  initialProgress = null,
  progressEpoch = 0,
  captureTimezone,
}: UseTaggingWorkspaceInput): TaggingWorkspaceController {
  const [state, dispatch] = useReducer(
    taggingReducer,
    INITIAL_TAGGING_WORKSPACE_STATE
  );
  const [saveStatus, setSaveStatus] = useState<ProgressSaveStatus>('idle');
  const [lastSaveError, setLastSaveError] = useState<string | null>(null);
  const [saves, setSaves] = useState<ProgressSaveEntry[]>([]);

  const prevDirHandleRef = useRef<FileSystemDirectoryHandle | null>(null);
  const appliedProgressRef = useRef<ProgressDocument | null>(null);
  const suppressNextAutoWriteRef = useRef(false);
  const savesRef = useRef<ProgressSaveEntry[]>([]);
  const lastSavedDigestRef = useRef<string>('');
  const mountedRef = useRef(true);

  const saverRef = useRef<ReturnType<typeof createDebouncedProgressSaver> | null>(null);
  if (!saverRef.current) {
    saverRef.current = createDebouncedProgressSaver(1000, (result) => {
      if (!mountedRef.current) return;
      if (result.written) {
        setSaveStatus('saved');
        setLastSaveError(null);
      } else if (result.conflict) {
        setSaveStatus('conflict');
        setLastSaveError(result.error ?? 'The progress file was changed elsewhere');
      } else {
        setSaveStatus('error');
        setLastSaveError(result.error ?? 'Could not write progress file');
      }
    });
  }

  useEffect(() => {
    mountedRef.current = true;
    const saver = saverRef.current;
    return () => {
      mountedRef.current = false;
      saver?.cancel();
    };
  }, []);

  // R-47: remember the progress file as it is now, so a change made elsewhere stops auto-save
  useEffect(() => {
    if (!directoryHandle) return;
    void saverRef.current?.captureBaseline(directoryHandle).then(() => {
      if (!mountedRef.current) return;
      setSaveStatus((status) => (status === 'conflict' ? 'idle' : status));
    });
  }, [directoryHandle, progressEpoch]);

  // Sync ingested folder assets, resumed `.dct-progress.json`, and background SHA-256 updates
  useEffect(() => {
    const dirChanged = prevDirHandleRef.current !== directoryHandle;
    prevDirHandleRef.current = directoryHandle;

    if (dirChanged) {
      appliedProgressRef.current = null;
      suppressNextAutoWriteRef.current = false;
      lastSavedDigestRef.current = '';
      savesRef.current = [];
      setSaves([]);
      setSaveStatus('idle');
      setLastSaveError(null);
    }

    const shouldApplyInitialProgress =
      initialProgress !== null && appliedProgressRef.current !== initialProgress;

    if (shouldApplyInitialProgress) {
      appliedProgressRef.current = initialProgress;
      suppressNextAutoWriteRef.current = true;
      const restoredSaves = [...initialProgress.saves];
      savesRef.current = restoredSaves;
      setSaves(restoredSaves);
    }

    dispatch({
      type: 'SYNC_ASSETS',
      assets,
      assetHashes,
      resetTags: dirChanged || shouldApplyInitialProgress,
      progress: shouldApplyInitialProgress ? initialProgress : undefined,
    });
  }, [directoryHandle, assets, assetHashes, initialProgress]);

  // Fast File lookup by assetId
  const fileLookup = useMemo(() => {
    const map = new Map<string, File>();
    for (const a of assets) {
      map.set(a.assetId, a.file);
    }
    return map;
  }, [assets]);

  const ingestedLookup = useMemo(() => {
    const map = new Map<string, IngestedAsset>();
    for (const a of assets) {
      map.set(a.assetId, a);
    }
    return map;
  }, [assets]);

  const personEligibility = useMemo(() => buildPersonEligibility(consentedList), [consentedList]);

  const ineligibleResets = useMemo<IneligibleTagReset[]>(() => {
    const resets: IneligibleTagReset[] = [];
    for (const asset of state.assets) {
      const personIds = getIneligiblePersonIds(asset, personEligibility);
      if (personIds.length > 0) {
        resets.push({ assetId: asset.assetId, personIds });
      }
    }
    return resets;
  }, [state.assets, personEligibility]);

  const resetIneligibleTags = useCallback(
    (assetIds?: string[]) => {
      const wanted = assetIds ? new Set(assetIds) : null;
      const resets = wanted
        ? ineligibleResets.filter((reset) => wanted.has(reset.assetId))
        : ineligibleResets;
      if (resets.length > 0) {
        dispatch({ type: 'RESET_INELIGIBLE_TAGS', resets });
      }
    },
    [ineligibleResets]
  );

  const filteredAssets = useMemo(
    () =>
      filterWorkspaceAssets(
        state.assets,
        state.statusFilter,
        state.typeFilter,
        state.assetSearchQuery,
        personEligibility
      ),
    [state.assets, state.statusFilter, state.typeFilter, state.assetSearchQuery, personEligibility]
  );

  const activeAsset = useMemo(
    () => state.assets.find((a) => a.assetId === state.activeAssetId) ?? null,
    [state.assets, state.activeAssetId]
  );

  const activeIngestedAsset = useMemo(
    () => (activeAsset ? ingestedLookup.get(activeAsset.assetId) ?? null : null),
    [activeAsset, ingestedLookup]
  );

  const stats = useMemo(
    () => computeWorkspaceStats(state.assets, personEligibility),
    [state.assets, personEligibility]
  );

  // Debounced (1s) identifiers-only write to .dct-progress.json whenever tags/hashes change
  useEffect(() => {
    if (!directoryHandle || !consentedList || state.assets.length === 0) {
      return;
    }

    const doc = buildProgressDocument({
      collectionRef: collectionRef || directoryHandle.name,
      projectId: consentedList.projectId,
      listGeneratedAt: consentedList.listGeneratedAt,
      assets: state.assets,
      saves,
      captureTimezone,
    });

    const digest = JSON.stringify(doc);
    if (suppressNextAutoWriteRef.current) {
      suppressNextAutoWriteRef.current = false;
      lastSavedDigestRef.current = digest;
      return;
    }

    if (digest === lastSavedDigestRef.current) {
      return;
    }

    // Avoid writing a blank progress file before user makes any tagging/review interaction
    const hasAnyUserState =
      state.assets.some(
        (a) =>
          a.personIds.length > 0 ||
          a.bystanderCount > 0 ||
          a.noPerson ||
          a.reviewedToEnd ||
          a.externalReviewConfirmed ||
          a.state === 'deleted'
      ) || saves.length > 0;
    if (!hasAnyUserState && lastSavedDigestRef.current === '') {
      return;
    }

    lastSavedDigestRef.current = digest;
    setSaveStatus('saving');
    saverRef.current?.schedule(directoryHandle, doc);
  }, [directoryHandle, consentedList, collectionRef, saves, state.assets, captureTimezone]);

  const flushProgress = useCallback(async () => {
    await saverRef.current?.flush();
  }, []);

  const recordSave = useCallback(
    async (entry: ProgressSaveEntry, assetsOverride?: AssetTagState[]) => {
      if (!directoryHandle || !consentedList) {
        throw new Error(
          'A collection folder and consented list are required to record a save.'
        );
      }
      const nextSaves = [...savesRef.current, entry];
      savesRef.current = nextSaves;
      setSaves(nextSaves);

      if (entry.held.length > 0) {
        dispatch({ type: 'MARK_ASSETS_HELD_FROM_SAVE', assetIds: entry.held });
      }

      const targetAssets = (assetsOverride ?? state.assets).map((asset) =>
        entry.held.includes(asset.assetId)
          ? {
              ...asset,
              isHeldFromSave: true,
              progressSha256: asset.sha256 ?? asset.progressSha256 ?? null,
            }
          : asset
      );

      const document = buildProgressDocument({
        collectionRef: collectionRef || directoryHandle.name,
        projectId: consentedList.projectId,
        listGeneratedAt: consentedList.listGeneratedAt,
        assets: targetAssets,
        saves: nextSaves,
        captureTimezone,
      });
      lastSavedDigestRef.current = JSON.stringify(document);
      setSaveStatus('saving');
      saverRef.current?.schedule(directoryHandle, document);
      const result = await saverRef.current?.flush();
      if (!result?.written) {
        const error = result?.error ?? 'Could not write progress file';
        setSaveStatus(result?.conflict ? 'conflict' : 'error');
        setLastSaveError(error);
        throw new Error(error);
      }
      setSaveStatus('saved');
      setLastSaveError(null);
    },
    [captureTimezone, collectionRef, consentedList, directoryHandle, state.assets]
  );

  return {
    state,
    dispatch,
    filteredAssets,
    activeAsset,
    activeIngestedAsset,
    stats,
    personEligibility,
    ineligibleResets,
    resetIneligibleTags,
    fileLookup,
    saves,
    saveStatus,
    lastSaveError,
    flushProgress,
    recordSave,
  };
}
