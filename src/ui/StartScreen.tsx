import React, { useMemo, useState } from 'react';
import { listTimezones } from '../folder';
import { ArrowRight, Tag, CheckCircle, Wrench } from 'lucide-react';
import type { StartScreenProps } from './types';
import { FolderSection } from './FolderSection';
import { AssetTable } from './AssetTable';
import { ListSection } from './ListSection';
import { ResumeBanner } from './ResumeBanner';
import { ProgressRecoveryPanel } from './ProgressRecoveryPanel';

export const StartScreen: React.FC<StartScreenProps> = ({
  pipeline,
  savedEntries,
  onProceed,
  onGoToCorrections,
}) => {
  const {
    assets,
    assetHashes,
    collectionRef,
    setCollectionRef,
    isReadyForTagging,
    folderName,
    consentedList,
    detectedProgress,
    progressReadError,
    progressRecovery,
    resolveProgressRecovery,
    folderOpenElsewhere,
    ignoreFolderOpenElsewhere,
    captureTimezone,
    setCaptureTimezone,
    reconciliation,
    listDeletionReminder,
  } = pipeline;

  const [workspaceNotice, setWorkspaceNotice] = useState<string | null>(null);
  const timezoneOptions = useMemo(() => listTimezones(captureTimezone), [captureTimezone]);

  const hasPreviousSaves =
    (detectedProgress?.saves.length ?? 0) > 0 || (savedEntries?.length ?? 0) > 0;

  const handleProceed = () => {
    if (!isReadyForTagging) return;
    if (onProceed) {
      onProceed();
    } else {
      setWorkspaceNotice('Collection verified and ready. Tagging Workspace is ready.');
    }
  };

  return (
    <div data-testid="start-screen" className="space-y-6">
      {/* 1. Collection Folder Ingestion */}
      <FolderSection pipeline={pipeline} />

      {/* R-47: the folder is already open in another DCT tab */}
      {folderOpenElsewhere && (
        <div
          data-testid="folder-open-elsewhere"
          role="alert"
          className="bg-rose-50 border border-rose-300 rounded-lg p-4 text-xs text-rose-950 space-y-2"
        >
          <p className="font-semibold">This folder is already open in another DCT tab</p>
          <p>
            Two tabs tagging the same folder would overwrite each other&apos;s progress. Close the
            other tab and open the folder again here, or continue here if the other tab is no
            longer in use; this tab stops saving if the other one writes progress.
          </p>
          <button
            type="button"
            data-testid="folder-open-elsewhere-continue-btn"
            onClick={ignoreFolderOpenElsewhere}
            className="px-3 py-1.5 rounded-md text-xs font-medium border bg-white text-slate-800 border-slate-300 hover:bg-slate-50"
          >
            Continue in this tab
          </button>
        </div>
      )}

      {/* R-44/R-45: damaged or missing progress file */}
      <ProgressRecoveryPanel offer={progressRecovery} onResolve={resolveProgressRecovery} />

      {/* Existing Progress Resume Banner & 7-day List Deletion Reminder */}
      <ResumeBanner
        detectedProgress={detectedProgress}
        progressReadError={progressReadError}
        reconciliation={reconciliation}
        listDeletionReminder={listDeletionReminder}
        savedEntries={savedEntries}
        isReadyForTagging={isReadyForTagging}
        onGoToCorrections={onGoToCorrections}
      />

      {/* Scanned Assets Table */}
      {assets.length > 0 && <AssetTable assets={assets} assetHashes={assetHashes} />}

      {/* 2. Consented Participants List Ingestion */}
      <ListSection pipeline={pipeline} />

      {/* 3. Collection Reference & Proceed Confirmation */}
      <div className="bg-white rounded-lg border border-slate-200 p-6 shadow-sm">
        <div className="flex items-center space-x-3 pb-4 border-b border-slate-100">
          <div className="p-2 bg-slate-100 rounded-lg text-slate-700">
            <Tag className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-900">3. Collection Reference Name</h2>
            <p className="text-xs text-slate-600">
              Unique collection reference prefilled from folder name, editable before export
            </p>
          </div>
        </div>

        <div className="mt-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex-1 max-w-md">
            <label htmlFor="collection-ref-input" className="block text-xs font-medium text-slate-700 mb-1">
              Collection Reference (<code className="font-mono text-slate-800">collection_ref</code>)
            </label>
            <input
              id="collection-ref-input"
              type="text"
              data-testid="collection-ref-input"
              value={collectionRef}
              onChange={(e) => setCollectionRef(e.target.value)}
              placeholder="e.g. sample-collection"
              className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-transparent"
            />
            {/* R-48: the time zone the cameras' clocks were set to */}
            <label
              htmlFor="capture-timezone-select"
              className="block text-xs font-medium text-slate-700 mt-3 mb-1"
            >
              Camera clock time zone (for photo capture times)
            </label>
            <select
              id="capture-timezone-select"
              data-testid="capture-timezone-select"
              value={captureTimezone}
              onChange={(e) => void setCaptureTimezone(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm font-mono text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-slate-900"
            >
              {timezoneOptions.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
            <p className="mt-1 text-[11px] text-slate-600">
              Photo times are stored without a zone; they are read in this zone and saved in UTC.
              It is kept with the collection&apos;s progress.
              {hasPreviousSaves
                ? ' Sheets already saved keep the times they were saved with; a correction sheet carries the new ones.'
                : ''}
            </p>
          </div>

          <div className="flex flex-col items-end space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              {hasPreviousSaves && !detectedProgress && onGoToCorrections && (
                <button
                  type="button"
                  data-testid="go-to-corrections-btn"
                  onClick={onGoToCorrections}
                  disabled={!isReadyForTagging}
                  className="inline-flex items-center px-4 py-2.5 border border-amber-300 text-sm font-medium rounded-md shadow-sm text-amber-900 bg-amber-50 hover:bg-amber-100 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:cursor-not-allowed transition"
                >
                  <Wrench className="w-4 h-4 mr-2" />
                  <span>Corrections &amp; Deletions</span>
                </button>
              )}

              <button
                type="button"
                data-testid="proceed-button"
                onClick={handleProceed}
                disabled={!isReadyForTagging}
                className="inline-flex items-center px-6 py-2.5 border border-transparent text-sm font-medium rounded-md shadow-sm text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed transition"
              >
                <span>{detectedProgress ? 'Resume collection' : 'Start tagging'}</span>
                <ArrowRight className="w-4 h-4 ml-2" />
              </button>
            </div>

            {!isReadyForTagging && (
              <p className="text-xs text-slate-600">
                {!folderName
                  ? 'Open a folder to start'
                  : !consentedList
                    ? 'Load a valid consented list to proceed'
                    : 'Awaiting folder scanning and validation'}
              </p>
            )}
          </div>
        </div>

        {workspaceNotice && (
          <div className="mt-4 p-3 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-800 flex items-center space-x-2">
            <CheckCircle className="w-4 h-4 text-emerald-600 flex-shrink-0" />
            <span>{workspaceNotice}</span>
          </div>
        )}
      </div>
    </div>
  );
};
