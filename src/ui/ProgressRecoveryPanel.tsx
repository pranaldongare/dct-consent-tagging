import React, { useState } from 'react';
import { LifeBuoy } from 'lucide-react';
import type { ProgressRecoveryChoice, ProgressRecoveryOffer } from './types';

interface ProgressRecoveryPanelProps {
  offer: ProgressRecoveryOffer | null;
  onResolve: (choice: ProgressRecoveryChoice) => Promise<void>;
}

/**
 * R-44/R-45: a damaged progress file is never overwritten without the agent's choice, and a folder
 * that has saved sheets but no progress file can have its tags rebuilt from those sheets.
 */
export const ProgressRecoveryPanel: React.FC<ProgressRecoveryPanelProps> = ({ offer, onResolve }) => {
  const [busy, setBusy] = useState(false);
  if (!offer) return null;

  const choose = async (choice: ProgressRecoveryChoice) => {
    setBusy(true);
    try {
      await onResolve(choice);
    } finally {
      setBusy(false);
    }
  };

  const damaged = offer.kind === 'damaged';
  const sheetCount = offer.usedSheets.length;
  const buttonClass =
    'px-3 py-1.5 rounded-md text-xs font-medium border transition disabled:opacity-50 disabled:cursor-not-allowed';

  return (
    <div
      data-testid="progress-recovery-panel"
      data-kind={offer.kind}
      role={damaged ? 'alert' : 'status'}
      className={`rounded-lg p-4 text-xs border space-y-3 ${
        damaged ? 'bg-rose-50 border-rose-300 text-rose-950' : 'bg-sky-50 border-sky-200 text-sky-950'
      }`}
    >
      <div className="flex items-start space-x-3">
        <LifeBuoy className="w-5 h-5 flex-shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="font-semibold">
            {damaged
              ? 'The progress file (.dct-progress.json) is damaged'
              : `This folder has ${sheetCount} saved sheet(s) but no progress file`}
          </p>
          {damaged ? (
            <p>
              Tagging is paused until you choose how to continue. The damaged file is kept as{' '}
              <span className="font-mono">.dct-progress.damaged-…json</span> whatever you choose.
              {offer.error ? ` (${offer.error})` : ''}
            </p>
          ) : (
            <p>
              You can rebuild the tags of the saved assets from these sheets, or start untagged.
            </p>
          )}
          {offer.rebuilt && (
            <p data-testid="progress-recovery-sheets">
              Sheets used: <span className="font-mono">{offer.usedSheets.join(', ')}</span>
            </p>
          )}
          {offer.skippedSheets.length > 0 && (
            <p data-testid="progress-recovery-skipped">
              Sheets not used:{' '}
              {offer.skippedSheets.map((s) => `${s.fileName} (${s.reason})`).join('; ')}
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {offer.backup && (
          <button
            type="button"
            data-testid="progress-recovery-backup-btn"
            disabled={busy}
            onClick={() => void choose('backup')}
            className={`${buttonClass} bg-emerald-700 text-white border-emerald-700 hover:bg-emerald-800`}
          >
            Restore from backup
          </button>
        )}
        {offer.rebuilt && (
          <button
            type="button"
            data-testid="progress-recovery-sheets-btn"
            disabled={busy}
            onClick={() => void choose('sheets')}
            className={`${buttonClass} bg-sky-700 text-white border-sky-700 hover:bg-sky-800`}
          >
            Rebuild from {sheetCount} saved sheet(s)
          </button>
        )}
        <button
          type="button"
          data-testid="progress-recovery-fresh-btn"
          disabled={busy}
          onClick={() => void choose('fresh')}
          className={`${buttonClass} bg-white text-slate-800 border-slate-300 hover:bg-slate-50`}
        >
          {damaged ? 'Start fresh (keep damaged file)' : 'Start untagged'}
        </button>
      </div>
    </div>
  );
};
