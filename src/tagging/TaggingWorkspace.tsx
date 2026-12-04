import React, { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import { Undo2, ArrowLeft, CheckCircle2, Loader2, HardDrive, UserX } from 'lucide-react';
import type { AggregateProgress, AssetType } from '../folder';
import type { ConsentedListResult } from '../list';
import { CenterViewerPane, type ViewerKeyboardActions } from '../viewers';
import { AssetListPane } from './AssetListPane';
import { PeoplePanel } from './PeoplePanel';
import { getIneligibleTags } from './selectors';
import type { TaggingWorkspaceController } from './useTaggingWorkspace';
import type { AssetTagState, TaggingFilterStatus, TaggingFilterType } from './types';
import {
  TAG_COPY_SKIP_LABELS,
  hasTagsToCopy,
  planTagCopy,
  previousAsset,
  type TagCopyResult,
} from './bulkTagging';

interface TaggingWorkspaceProps {
  controller: TaggingWorkspaceController;
  consentedList: ConsentedListResult | null;
  hashingProgress: AggregateProgress;
  hashingCompleted: boolean;
  onBackToStart: () => void;
  onGoToReview?: () => void;
  onGoToCorrections?: () => void;
}

function clampWidth(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    return true;
  }
  return target.isContentEditable;
}

function shouldAllowNativeSpace(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const role = target.getAttribute('role');
  if (role === 'option') {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  if (tag === 'button' || tag === 'a' || tag === 'summary') {
    return true;
  }
  if (tag === 'input') {
    return (target as HTMLInputElement).type !== 'range';
  }
  return (
    role === 'button' ||
    role === 'checkbox' ||
    role === 'menuitem' ||
    role === 'switch' ||
    role === 'tab'
  );
}

function isSeparatorOrSlider(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target.getAttribute('role') === 'separator') {
    return true;
  }
  return target instanceof HTMLInputElement && target.type === 'range';
}

export const TaggingWorkspace: React.FC<TaggingWorkspaceProps> = ({
  controller,
  consentedList,
  hashingProgress,
  hashingCompleted,
  onBackToStart,
  onGoToReview,
  onGoToCorrections,
}) => {
  const {
    state,
    dispatch,
    filteredAssets,
    activeAsset,
    stats,
    personEligibility,
    ineligibleResets,
    resetIneligibleTags,
    fileLookup,
    saves,
    saveStatus,
    flushProgress,
  } = controller;

  const [confirmingIneligibleBatch, setConfirmingIneligibleBatch] = useState(false);
  const undoCount = state.undoStack?.length ?? 0;
  const ineligibleTagCount = ineligibleResets.reduce(
    (total, reset) => total + reset.personIds.length,
    0
  );
  const activeIneligibleTags = useMemo(
    () => (activeAsset ? getIneligibleTags(activeAsset, personEligibility) : []),
    [activeAsset, personEligibility]
  );

  const [leftWidth, setLeftWidth] = useState(290);
  const [rightWidth, setRightWidth] = useState(350);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const viewerActionsRef = useRef<ViewerKeyboardActions | null>(null);
  const resizingRef = useRef<'left' | 'right' | null>(null);
  const startXRef = useRef(0);
  const startWidthRef = useRef(0);

  const activeFilteredIndex = activeAsset
    ? filteredAssets.findIndex((a) => a.assetId === activeAsset.assetId)
    : -1;

  const hasPrev = activeFilteredIndex > 0;
  const hasNext = activeFilteredIndex >= 0 && activeFilteredIndex < filteredAssets.length - 1;

  const handleSelectAsset = useCallback(
    (assetId: string) => {
      dispatch({ type: 'SELECT_ASSET', assetId });
    },
    [dispatch]
  );

  // R-51: copy tags to several assets, or from the previous one
  const [selectionMode, setSelectionMode] = useState(false);
  const [bulkSelectedIds, setBulkSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkMessage, setBulkMessage] = useState<string | null>(null);

  const toggleBulkSelect = useCallback((assetId: string) => {
    setBulkSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(assetId)) next.delete(assetId);
      else next.add(assetId);
      return next;
    });
  }, []);

  const applyTagCopy = useCallback(
    (source: AssetTagState, targets: AssetTagState[]) => {
      if (!consentedList) return;
      if (!hasTagsToCopy(source)) {
        setBulkMessage(`${source.assetId} has no tags to copy.`);
        return;
      }
      const result = planTagCopy(source, targets, consentedList);
      if (result.plans.length > 0) {
        dispatch({ type: 'APPLY_TAG_COPY', plans: result.plans });
      }
      setBulkMessage(describeTagCopy(source.assetId, result));
    },
    [consentedList, dispatch]
  );

  const applyToSelected = useCallback(() => {
    if (!activeAsset) return;
    const targets = state.assets.filter((asset) => bulkSelectedIds.has(asset.assetId));
    applyTagCopy(activeAsset, targets);
  }, [activeAsset, applyTagCopy, bulkSelectedIds, state.assets]);

  const copyFromPrevious = useCallback(() => {
    if (!activeAsset) return;
    const source = previousAsset(filteredAssets, activeAsset.assetId);
    if (!source) {
      setBulkMessage('There is no previous asset in the list to copy from.');
      return;
    }
    applyTagCopy(source, [activeAsset]);
  }, [activeAsset, applyTagCopy, filteredAssets]);

  const goToPrevAsset = useCallback(() => {
    if (activeFilteredIndex > 0) {
      const target = filteredAssets[activeFilteredIndex - 1];
      if (target) {
        dispatch({ type: 'SELECT_ASSET', assetId: target.assetId });
      }
    }
  }, [activeFilteredIndex, filteredAssets, dispatch]);

  const goToNextAsset = useCallback(() => {
    if (activeFilteredIndex >= 0 && activeFilteredIndex < filteredAssets.length - 1) {
      const target = filteredAssets[activeFilteredIndex + 1];
      if (target) {
        dispatch({ type: 'SELECT_ASSET', assetId: target.assetId });
      }
    } else if (activeFilteredIndex === -1 && filteredAssets.length > 0) {
      const first = filteredAssets[0];
      if (first) {
        dispatch({ type: 'SELECT_ASSET', assetId: first.assetId });
      }
    }
  }, [activeFilteredIndex, filteredAssets, dispatch]);

  // Global keyboard map for Tagging Workspace (app-design.md §2.2 & R-17)
  useEffect(() => {
    let spaceHandled = false;

    const handleKeyDown = (e: KeyboardEvent) => {
      // R-50: Ctrl+Z / Cmd+Z undoes the last tagging change, outside text fields
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        (e.key === 'z' || e.key === 'Z') &&
        !isEditableElement(e.target)
      ) {
        e.preventDefault();
        dispatch({ type: 'UNDO' });
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }
      const isRangeInput = e.target instanceof HTMLInputElement && e.target.type === 'range';
      if (isEditableElement(e.target) && !(isRangeInput && e.key === ' ')) {
        return;
      }

      switch (e.key) {
        case '/':
          e.preventDefault();
          searchInputRef.current?.focus();
          break;
        case 'ArrowUp':
        case 'ArrowLeft':
          if (isSeparatorOrSlider(e.target)) {
            return;
          }
          e.preventDefault();
          goToPrevAsset();
          break;
        case 'ArrowDown':
        case 'ArrowRight':
          if (isSeparatorOrSlider(e.target)) {
            return;
          }
          e.preventDefault();
          goToNextAsset();
          break;
        case ' ':
          if (shouldAllowNativeSpace(e.target)) {
            return;
          }
          if (viewerActionsRef.current?.togglePlayPause) {
            e.preventDefault();
            e.stopPropagation();
            spaceHandled = true;
            viewerActionsRef.current.togglePlayPause();
          }
          break;
        case '+':
        case '=':
          if (viewerActionsRef.current?.zoomIn) {
            e.preventDefault();
            viewerActionsRef.current.zoomIn();
          }
          break;
        case '-':
        case '_':
          if (viewerActionsRef.current?.zoomOut) {
            e.preventDefault();
            viewerActionsRef.current.zoomOut();
          }
          break;
        case '0':
          if (viewerActionsRef.current?.zoomReset) {
            e.preventDefault();
            viewerActionsRef.current.zoomReset();
          }
          break;
        case 'n':
        case 'N':
          if (activeAsset) {
            e.preventDefault();
            dispatch({ type: 'TOGGLE_NO_PERSON', assetId: activeAsset.assetId });
          }
          break;
        case 'b':
        case 'B':
          if (activeAsset) {
            e.preventDefault();
            dispatch({ type: 'INCREMENT_BYSTANDER', assetId: activeAsset.assetId });
          }
          break;
        case 'c':
        case 'C':
          // R-51: copy tags from the previous asset in the list
          if (activeAsset) {
            e.preventDefault();
            copyFromPrevious();
          }
          break;
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ' && spaceHandled) {
        e.preventDefault();
        e.stopPropagation();
        spaceHandled = false;
      }
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    window.addEventListener('keyup', handleKeyUp, { capture: true });
    return () => {
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
      window.removeEventListener('keyup', handleKeyUp, { capture: true });
    };
  }, [activeAsset, copyFromPrevious, dispatch, goToPrevAsset, goToNextAsset]);

  // Pane drag-resize handlers (app-design.md §2.5)
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (!resizingRef.current) return;
      const dx = e.clientX - startXRef.current;
      if (resizingRef.current === 'left') {
        setLeftWidth(clampWidth(startWidthRef.current + dx, 220, 440));
      } else {
        setRightWidth(clampWidth(startWidthRef.current - dx, 260, 480));
      }
    };

    const handlePointerUp = () => {
      resizingRef.current = null;
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, []);

  const handleBack = async () => {
    await flushProgress();
    onBackToStart();
  };

  const activeFile = activeAsset ? fileLookup.get(activeAsset.assetId) ?? null : null;

  return (
    <div
      data-testid="tagging-workspace"
      className="flex flex-col flex-1 min-h-0 bg-slate-100 overflow-hidden"
    >
      {/* Workspace Action & Status Bar */}
      <div className="bg-white border-b border-slate-200 px-4 py-2 flex items-center justify-between text-xs flex-shrink-0">
        <div className="flex items-center space-x-3">
          <button
            type="button"
            data-testid="back-to-start-btn"
            onClick={() => void handleBack()}
            className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 font-medium transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Start</span>
          </button>

          {/* R-50: undo the last tagging change */}
          <button
            type="button"
            data-testid="undo-btn"
            onClick={() => dispatch({ type: 'UNDO' })}
            disabled={undoCount === 0}
            title="Undo the last tagging change (Ctrl+Z)"
            className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 font-medium transition disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Undo2 className="w-3.5 h-3.5" />
            <span>Undo{undoCount > 0 ? ` (${undoCount})` : ''}</span>
          </button>

          {consentedList && (
            <span className="text-slate-600">
              Project: <strong className="text-slate-900">{consentedList.projectName}</strong>
            </span>
          )}
          {onGoToReview && (
            <button
              type="button"
              data-testid="go-to-review-btn"
              onClick={async () => {
                await flushProgress();
                onGoToReview();
              }}
              className="rounded border border-sky-300 bg-sky-50 px-2.5 py-1 font-medium text-sky-800 hover:bg-sky-100"
            >
              Review &amp; Save
            </button>
          )}
          {onGoToCorrections && saves.length > 0 && (
            <button
              type="button"
              data-testid="workspace-go-to-corrections-btn"
              onClick={async () => {
                await flushProgress();
                onGoToCorrections();
              }}
              className="rounded border border-amber-300 bg-amber-50 px-2.5 py-1 font-medium text-amber-800 hover:bg-amber-100"
            >
              Corrections &amp; Deletions
            </button>
          )}
        </div>

        <div className="flex items-center space-x-4 text-slate-600">
          {/* Background Hashing Status */}
          <div data-testid="workspace-hashing-status" className="flex items-center space-x-1.5">
            {hashingCompleted ? (
              <span className="inline-flex items-center text-emerald-700">
                <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                All {stats.totalCount} hashes verified
              </span>
            ) : (
              <span className="inline-flex items-center text-sky-700">
                <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
                Hashing {hashingProgress.completedAssets}/{hashingProgress.totalAssets} (
                {hashingProgress.overallPercent}%)
              </span>
            )}
          </div>

          <span aria-hidden="true" className="text-slate-400">|</span>

          {/* Progress Auto-Save Status */}
          <div
            data-testid="progress-save-status"
            className="flex items-center space-x-1.5 font-mono text-[11px]"
          >
            <HardDrive className="w-3.5 h-3.5 text-slate-500" />
            {saveStatus === 'saving' && <span className="text-amber-800">Saving progress...</span>}
            {saveStatus === 'saved' && (
              <span className="text-emerald-700">Progress saved (.dct-progress.json)</span>
            )}
            {saveStatus === 'idle' && <span className="text-slate-600">Auto-save ready (1s)</span>}
            {saveStatus === 'error' && (
              <span className="text-slate-600" title="Directory handle read-only or mock">
                In-session state
              </span>
            )}
            {saveStatus === 'conflict' && (
              <span className="text-rose-700">Auto-save stopped</span>
            )}
          </div>
        </div>
      </div>

      {/* R-47: someone else changed the progress file; auto-save stopped */}
      {saveStatus === 'conflict' && (
        <div
          data-testid="progress-conflict-banner"
          role="alert"
          className="mx-4 mt-3 rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-950"
        >
          <p className="font-semibold">The progress file was changed outside this window</p>
          <p className="mt-0.5">
            Another DCT window or another program wrote <span className="font-mono">.dct-progress.json</span>.
            Auto-save has stopped so that neither copy is overwritten; changes made here from now on
            are not saved. Close the other window, then open the folder again.
          </p>
        </div>
      )}

      {/* R-51: copy tags to several assets, or from the previous asset */}
      <div
        data-testid="bulk-tag-bar"
        className="mx-4 mt-3 flex flex-wrap items-center gap-2 text-xs"
      >
        <button
          type="button"
          data-testid="copy-previous-btn"
          onClick={copyFromPrevious}
          disabled={!activeAsset || activeFilteredIndex <= 0}
          title="Add the previous asset's tags to this one (c)"
          className="px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 font-medium disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Copy tags from previous (c)
        </button>
        <button
          type="button"
          data-testid="select-mode-btn"
          aria-pressed={selectionMode}
          onClick={() => {
            setSelectionMode((on) => !on);
            setBulkSelectedIds(new Set());
          }}
          className={`px-2.5 py-1 rounded border font-medium ${
            selectionMode
              ? 'bg-slate-900 text-white border-slate-900'
              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
          }`}
        >
          {selectionMode ? 'Done selecting' : 'Select several'}
        </button>
        {selectionMode && (
          <>
            <span data-testid="bulk-selected-count" className="text-slate-700">
              {bulkSelectedIds.size} selected
            </span>
            <button
              type="button"
              data-testid="bulk-select-shown-btn"
              onClick={() => setBulkSelectedIds(new Set(filteredAssets.map((a) => a.assetId)))}
              className="px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            >
              Select all shown
            </button>
            <button
              type="button"
              data-testid="bulk-clear-btn"
              onClick={() => setBulkSelectedIds(new Set())}
              disabled={bulkSelectedIds.size === 0}
              className="px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              Clear
            </button>
            <button
              type="button"
              data-testid="bulk-apply-btn"
              onClick={applyToSelected}
              disabled={!activeAsset || bulkSelectedIds.size === 0}
              className="px-2.5 py-1 rounded border border-sky-700 bg-sky-700 text-white font-medium hover:bg-sky-800 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Add tags of {activeAsset?.assetId ?? 'the open asset'} to selected
            </button>
          </>
        )}
        {bulkMessage && (
          <span data-testid="bulk-result" role="status" className="text-slate-700">
            {bulkMessage}{' '}
            <button
              type="button"
              onClick={() => setBulkMessage(null)}
              className="underline text-slate-600"
              aria-label="Dismiss"
            >
              ok
            </button>
          </span>
        )}
      </div>

      {/* Tagged people the loaded list no longer allows (R-42): withdrawn, minor, expired */}
      {ineligibleResets.length > 0 && (
        <div
          role="alert"
          data-testid="ineligible-batch-banner"
          className="bg-red-50 border-b border-red-300 px-4 py-2 text-xs text-red-900 flex items-center justify-between gap-3 flex-shrink-0"
        >
          <div className="flex items-start space-x-1.5">
            <UserX className="w-4 h-4 mt-0.5 flex-shrink-0 text-red-700" />
            <span data-testid="ineligible-batch-summary">
              {ineligibleResets.length === 1 ? '1 asset has' : `${ineligibleResets.length} assets have`}{' '}
              {ineligibleTagCount === 1 ? '1 tagged participant' : `${ineligibleTagCount} tagged participants`}{' '}
              who {ineligibleTagCount === 1 ? 'is' : 'are'} no longer eligible: not on the current
              consented list (consent withdrawn or removed), marked as a minor, or with consent that
              had expired before capture. Resetting removes those tags and counts each as a
              bystander; the assets will be held until redacted or deleted.
            </span>
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <button
              type="button"
              data-testid="ineligible-show-btn"
              onClick={() => dispatch({ type: 'SET_STATUS_FILTER', filter: 'ineligible' })}
              className="px-2 py-1 rounded border border-red-300 bg-white text-red-800 hover:bg-red-100"
            >
              Show affected
            </button>
            {confirmingIneligibleBatch ? (
              <>
                <button
                  type="button"
                  data-testid="ineligible-batch-confirm-btn"
                  onClick={() => {
                    setConfirmingIneligibleBatch(false);
                    resetIneligibleTags();
                  }}
                  className="px-2 py-1 rounded bg-red-700 text-white font-medium hover:bg-red-800"
                >
                  Confirm reset of {ineligibleResets.length}{' '}
                  {ineligibleResets.length === 1 ? 'asset' : 'assets'}
                </button>
                <button
                  type="button"
                  data-testid="ineligible-batch-cancel-btn"
                  onClick={() => setConfirmingIneligibleBatch(false)}
                  className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                data-testid="ineligible-batch-reset-btn"
                onClick={() => setConfirmingIneligibleBatch(true)}
                className="px-2 py-1 rounded border border-red-400 bg-white text-red-800 font-medium hover:bg-red-100"
              >
                Reset all…
              </button>
            )}
          </div>
        </div>
      )}

      {/* Three-Pane Tagging Area */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <AssetListPane
          assets={filteredAssets}
          activeAssetId={state.activeAssetId}
          fileLookup={fileLookup}
          stats={stats}
          statusFilter={state.statusFilter}
          typeFilter={state.typeFilter}
          searchQuery={state.assetSearchQuery}
          widthPx={leftWidth}
          personEligibility={personEligibility}
          onSelectAsset={handleSelectAsset}
          selectionMode={selectionMode}
          bulkSelectedIds={bulkSelectedIds}
          onToggleBulkSelect={toggleBulkSelect}
          onStatusFilterChange={(filter: TaggingFilterStatus) =>
            dispatch({ type: 'SET_STATUS_FILTER', filter })
          }
          onTypeFilterChange={(filter: TaggingFilterType) =>
            dispatch({ type: 'SET_TYPE_FILTER', filter: filter as 'all' | AssetType })
          }
          onSearchQueryChange={(query) => dispatch({ type: 'SET_ASSET_SEARCH_QUERY', query })}
          onClearFilters={() => dispatch({ type: 'CLEAR_FILTERS' })}
        />

        {/* Left Resizer */}
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="Resize asset list pane"
          aria-valuemin={220}
          aria-valuemax={440}
          aria-valuenow={leftWidth}
          onPointerDown={(e) => {
            resizingRef.current = 'left';
            startXRef.current = e.clientX;
            startWidthRef.current = leftWidth;
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              setLeftWidth((w) => clampWidth(w - 16, 220, 440));
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              setLeftWidth((w) => clampWidth(w + 16, 220, 440));
            } else if (e.key === 'Home') {
              e.preventDefault();
              setLeftWidth(220);
            } else if (e.key === 'End') {
              e.preventDefault();
              setLeftWidth(440);
            }
          }}
          className="w-1 bg-slate-200 hover:bg-sky-400 focus:outline-none focus:bg-sky-600 focus:ring-2 focus:ring-sky-600 cursor-col-resize flex-shrink-0 transition-colors"
        />

        <CenterViewerPane
          asset={activeAsset}
          file={activeFile}
          activeIndex={activeFilteredIndex}
          totalFilteredCount={filteredAssets.length}
          hasPrev={hasPrev}
          hasNext={hasNext}
          onPrev={goToPrevAsset}
          onNext={goToNextAsset}
          onReviewedToEnd={(assetId) =>
            dispatch({ type: 'MARK_REVIEWED_TO_END', assetId })
          }
          onConfirmExternalReview={(assetId, confirmed) =>
            dispatch({ type: 'CONFIRM_EXTERNAL_REVIEW', assetId, confirmed })
          }
          onConfirmChangedTags={(assetId) =>
            dispatch({ type: 'CONFIRM_CHANGED_TAGS', assetId })
          }
          onDurationKnown={(assetId, durationSeconds) =>
            dispatch({ type: 'UPDATE_DURATION', assetId, durationSeconds })
          }
          actionsRef={viewerActionsRef}
        />

        {/* Right Resizer */}
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="Resize people panel"
          aria-valuemin={260}
          aria-valuemax={480}
          aria-valuenow={rightWidth}
          onPointerDown={(e) => {
            resizingRef.current = 'right';
            startXRef.current = e.clientX;
            startWidthRef.current = rightWidth;
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              setRightWidth((w) => clampWidth(w + 16, 260, 480));
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              setRightWidth((w) => clampWidth(w - 16, 260, 480));
            } else if (e.key === 'Home') {
              e.preventDefault();
              setRightWidth(260);
            } else if (e.key === 'End') {
              e.preventDefault();
              setRightWidth(480);
            }
          }}
          className="w-1 bg-slate-200 hover:bg-sky-400 focus:outline-none focus:bg-sky-600 focus:ring-2 focus:ring-sky-600 cursor-col-resize flex-shrink-0 transition-colors"
        />

        <PeoplePanel
          asset={activeAsset}
          consentedList={consentedList}
          searchQuery={state.personSearchQuery}
          widthPx={rightWidth}
          searchInputRef={searchInputRef}
          onSearchQueryChange={(query) => dispatch({ type: 'SET_PERSON_SEARCH_QUERY', query })}
          onAddPerson={(personId, isSelectable) => {
            if (!activeAsset) return;
            dispatch({
              type: 'ADD_PERSON_TAG',
              assetId: activeAsset.assetId,
              personId,
              isSelectable,
            });
          }}
          onRemovePerson={(personId) => {
            if (!activeAsset) return;
            dispatch({
              type: 'REMOVE_PERSON_TAG',
              assetId: activeAsset.assetId,
              personId,
            });
          }}
          onIncrementBystander={() => {
            if (!activeAsset) return;
            dispatch({ type: 'INCREMENT_BYSTANDER', assetId: activeAsset.assetId });
          }}
          onDecrementBystander={() => {
            if (!activeAsset) return;
            dispatch({ type: 'DECREMENT_BYSTANDER', assetId: activeAsset.assetId });
          }}
          onToggleNoPerson={() => {
            if (!activeAsset) return;
            dispatch({ type: 'TOGGLE_NO_PERSON', assetId: activeAsset.assetId });
          }}
          onRequestNewList={() => void handleBack()}
          ineligibleTags={activeIneligibleTags}
          onResetIneligibleTags={() => {
            if (!activeAsset) return;
            resetIneligibleTags([activeAsset.assetId]);
          }}
        />
      </div>
    </div>
  );
};

/** R-51: what a tag copy did, with asset paths and counts only (no names). */
function describeTagCopy(sourceId: string, result: TagCopyResult): string {
  const parts = [`Added tags of ${sourceId} to ${result.plans.length} asset(s).`];
  const bySkip = new Map<string, number>();
  for (const skip of result.skipped) {
    if (skip.reason === 'source') continue;
    const label = TAG_COPY_SKIP_LABELS[skip.reason];
    bySkip.set(label, (bySkip.get(label) ?? 0) + 1);
  }
  for (const [label, count] of bySkip) parts.push(`${count} skipped: ${label}.`);
  const notAdded = result.notAdded.reduce((n, entry) => n + entry.personIds.length, 0);
  if (notAdded > 0) {
    parts.push(
      `${notAdded} person tag(s) not added: not selectable at that capture time, or the sensor already has its wearer.`
    );
  }
  return parts.join(' ');
}
