import type { AssetType } from '../folder';
import type { ExportCsvRow } from '../validation';

export interface ExportSheetBuildResult {
  exportId: string;
  exportedAt: string;
  collectionRef: string;
  fileName: string;
  csvText: string;
  rows: ExportCsvRow[];
  heldAssets: string[];
  missingHashAssets: string[];
  fileDateAssets: string[];
}

export interface FilenamePiiWarning {
  assetId: string;
  message: string;
}

export interface ReviewErrorItem {
  key: string;
  code: string;
  message: string;
  assetId?: string;
  line?: number;
  source: 'validator' | 'readiness';
}

export interface ReviewSummaryMetrics {
  totalAssets: number;
  deletedAssets: number;
  exportRowCount: number;
  personTagRows: number;
  uniquePeopleTagged: number;
  heldAssetsCount: number;
  notDoneAssetsCount: number;
  unhashedAssetsCount: number;
  countsByType: Record<AssetType, number>;
}

export interface SaveSheetResult {
  saved: boolean;
  fileName: string;
  exportId: string;
  savedAt: string;
  csvText: string;
  heldAssets: string[];
  error?: string;
}

export interface ReviewCandidate {
  sheet: ExportSheetBuildResult;
  errors: ReviewErrorItem[];
  warnings: ReviewErrorItem[];
  metrics: ReviewSummaryMetrics;
  canSave: boolean;
  canDownload: boolean;
  filenameWarnings: FilenamePiiWarning[];
  /** R-52: with doneOnly, a batch sheet of the assets that are done */
  saveSheet: (options?: { doneOnly?: boolean }) => Promise<SaveSheetResult>;
  /** R-52: a batch sheet can be saved now (some assets done, some not) */
  canSaveDone: boolean;
  doneAssetCount: number;
  downloadCopy: () => boolean;
  isSaving: boolean;
  saveError: string | null;
  lastSaved: SaveSheetResult | null;
}
