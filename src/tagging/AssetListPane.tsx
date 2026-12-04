import React, { useEffect, useRef, useState } from 'react';
import {
  FileImage,
  FileVideo,
  FileAudio,
  FileSpreadsheet,
  FileText,
  FileQuestion,
  Search,
  Filter,
} from 'lucide-react';
import { hasNativePreview, type AssetType } from '../folder';
import { createTypedBlobUrl, safeRevokeBlobUrl } from '../viewers';
import { getAssetStatusInfo, type PersonEligibility } from './selectors';
import type {
  AssetStatusVariant,
  AssetTagState,
  TaggingFilterStatus,
  TaggingFilterType,
  WorkspaceStats,
} from './types';

const VIRTUALIZATION_THRESHOLD = 80;
const VIRTUAL_ROW_HEIGHT_PX = 68;
const VIRTUAL_OVERSCAN_ROWS = 6;

interface AssetListPaneProps {
  assets: AssetTagState[];
  activeAssetId: string | null;
  fileLookup: Map<string, File>;
  stats: WorkspaceStats;
  statusFilter: TaggingFilterStatus;
  typeFilter: TaggingFilterType;
  searchQuery: string;
  widthPx: number;
  personEligibility?: PersonEligibility;
  onSelectAsset: (assetId: string) => void;
  /** R-51: while on, a click toggles the asset in the multi-selection instead of opening it */
  selectionMode?: boolean;
  bulkSelectedIds?: ReadonlySet<string>;
  onToggleBulkSelect?: (assetId: string) => void;
  onStatusFilterChange: (filter: TaggingFilterStatus) => void;
  onTypeFilterChange: (filter: TaggingFilterType) => void;
  onSearchQueryChange: (query: string) => void;
  onClearFilters: () => void;
}

const STATUS_BADGE_STYLES: Record<AssetStatusVariant, string> = {
  neutral: 'bg-slate-100 text-slate-700 border-slate-300',
  done: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  warning: 'bg-amber-50 text-amber-800 border-amber-300',
  error: 'bg-rose-50 text-rose-800 border-rose-300 font-semibold',
};

function renderTypeIcon(assetType: AssetType): React.ReactNode {
  const iconCls = 'w-5 h-5 text-slate-500';
  switch (assetType) {
    case 'image':
      return <FileImage className={iconCls} />;
    case 'video':
      return <FileVideo className={iconCls} />;
    case 'audio':
      return <FileAudio className={iconCls} />;
    case 'sensor':
      return <FileSpreadsheet className={iconCls} />;
    case 'document':
      return <FileText className={iconCls} />;
    default:
      return <FileQuestion className={iconCls} />;
  }
}

interface AssetThumbnailProps {
  asset: AssetTagState;
  file?: File;
}

const AssetThumbnail: React.FC<AssetThumbnailProps> = ({ asset, file }) => {
  const canPreviewImage =
    asset.assetType === 'image' && hasNativePreview('image', asset.assetId) && file !== undefined;
  const canPreviewVideo =
    asset.assetType === 'video' && hasNativePreview('video', asset.assetId) && file !== undefined;
  const canPreview = canPreviewImage || canPreviewVideo;

  const [thumbUrl, setThumbUrl] = useState<string>('');
  const [mediaFailed, setMediaFailed] = useState(false);
  const [videoReady, setVideoReady] = useState(false);

  useEffect(() => {
    setMediaFailed(false);
    setVideoReady(false);
    if (!canPreview || !file) {
      setThumbUrl('');
      return;
    }
    const url = createTypedBlobUrl(file, asset.assetId);
    setThumbUrl(url);
    return () => {
      safeRevokeBlobUrl(url);
    };
  }, [asset.assetId, canPreview, file]);

  if (canPreviewImage && thumbUrl && !mediaFailed) {
    return (
      <div className="w-10 h-10 rounded border border-slate-200 bg-slate-100 overflow-hidden flex-shrink-0">
        <img
          data-testid={`asset-thumb-img-${asset.assetId}`}
          src={thumbUrl}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setMediaFailed(true)}
          className="w-full h-full object-cover"
        />
      </div>
    );
  }

  if (canPreviewVideo && thumbUrl && !mediaFailed) {
    return (
      <div className="w-10 h-10 rounded border border-slate-200 bg-slate-900 overflow-hidden flex-shrink-0 relative flex items-center justify-center">
        {!videoReady && renderTypeIcon('video')}
        <video
          data-testid={`asset-thumb-video-${asset.assetId}`}
          src={thumbUrl}
          muted
          playsInline
          preload="metadata"
          onLoadedMetadata={(e) => {
            try {
              if (e.currentTarget.currentTime === 0) {
                e.currentTarget.currentTime = 0.01;
              }
            } catch {
              // Ignore seek errors on short/unseekable metadata
            }
          }}
          onLoadedData={() => setVideoReady(true)}
          onError={() => setMediaFailed(true)}
          className={`w-full h-full object-cover ${videoReady ? 'block' : 'hidden'}`}
        />
      </div>
    );
  }

  return (
    <div className="w-10 h-10 rounded border border-slate-200 bg-slate-100 flex items-center justify-center flex-shrink-0">
      {renderTypeIcon(asset.assetType)}
    </div>
  );
};

interface AssetListRowProps {
  asset: AssetTagState;
  file?: File;
  isSelected: boolean;
  fixedHeightPx?: number;
  personEligibility?: PersonEligibility;
  onSelectAsset: (assetId: string) => void;
  /** R-51: shown and toggled in select mode */
  bulkSelected?: boolean;
  isActive?: boolean;
}

const AssetListRow: React.FC<AssetListRowProps> = React.memo(
  ({
    asset,
    file,
    isSelected,
    fixedHeightPx,
    personEligibility,
    onSelectAsset,
    bulkSelected,
    isActive = isSelected,
  }) => {
    const statusInfo = getAssetStatusInfo(asset, personEligibility);
    const showSecondaryDecisionPills =
      statusInfo.primaryStatus === 'ineligible' ||
      statusInfo.primaryStatus === 'not_fully_reviewed' ||
      statusInfo.primaryStatus === 'changed' ||
      statusInfo.primaryStatus === 'missing';

    return (
      <button
        type="button"
        role="option"
        aria-selected={isSelected}
        data-testid={`workspace-asset-item-${asset.assetId}`}
        data-bulk-selected={bulkSelected === undefined ? undefined : String(bulkSelected)}
        onClick={() => onSelectAsset(asset.assetId)}
        style={fixedHeightPx !== undefined ? { height: `${fixedHeightPx}px` } : undefined}
        className={`w-full text-left px-3 py-2.5 flex items-start space-x-2.5 transition focus:outline-none focus:ring-2 focus:ring-inset focus:ring-slate-900 overflow-hidden ${
          isActive ? 'bg-sky-50 border-l-4 border-l-slate-900' : 'hover:bg-slate-50'
        }`}
      >
        {bulkSelected !== undefined && (
          <span
            aria-hidden="true"
            className={`mt-1 w-4 h-4 flex-shrink-0 rounded border flex items-center justify-center text-[10px] ${
              bulkSelected
                ? 'bg-slate-900 border-slate-900 text-white'
                : 'bg-white border-slate-400 text-transparent'
            }`}
          >
            ✓
          </span>
        )}
        <AssetThumbnail asset={asset} file={file} />

        <div className="min-w-0 flex-1 space-y-1">
          <div
            className={`text-xs font-mono truncate ${
              isActive ? 'font-semibold text-slate-900' : 'text-slate-800'
            }`}
            title={asset.assetId}
          >
            {asset.assetId}
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-700 border border-slate-200">
              {asset.assetType}
            </span>

            <span
              data-testid={`workspace-asset-status-${asset.assetId}`}
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium border ${STATUS_BADGE_STYLES[statusInfo.variant]}`}
            >
              {statusInfo.label}
            </span>

            {showSecondaryDecisionPills && asset.personIds.length > 0 && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-sky-50 text-sky-700 border border-sky-200">
                tagged ({asset.personIds.length})
              </span>
            )}

            {showSecondaryDecisionPills && asset.noPerson && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-sky-50 text-sky-700 border border-sky-200">
                no person
              </span>
            )}

            {statusInfo.hasBystanders && statusInfo.primaryStatus !== 'bystander_only' && (
              <span
                data-testid={`workspace-asset-bystander-${asset.assetId}`}
                className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-50 text-amber-800 border border-amber-300"
              >
                bystander ({asset.bystanderCount})
              </span>
            )}
          </div>
        </div>
      </button>
    );
  }
);

AssetListRow.displayName = 'AssetListRow';

export const AssetListPane: React.FC<AssetListPaneProps> = ({
  assets,
  activeAssetId,
  fileLookup,
  stats,
  statusFilter,
  typeFilter,
  searchQuery,
  widthPx,
  personEligibility,
  onSelectAsset,
  selectionMode = false,
  bulkSelectedIds,
  onToggleBulkSelect,
  onStatusFilterChange,
  onTypeFilterChange,
  onSearchQueryChange,
  onClearFilters,
}) => {
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);

  const isVirtualized = assets.length > VIRTUALIZATION_THRESHOLD;

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;

    const updateHeight = () => {
      if (el.clientHeight > 0) {
        const maxBounded =
          typeof window !== 'undefined' && window.innerHeight > 0
            ? Math.min(el.clientHeight, window.innerHeight)
            : el.clientHeight;
        setViewportHeight(maxBounded);
      }
    };
    updateHeight();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateHeight);
      observer.observe(el);
      return () => observer.disconnect();
    }
    return undefined;
  }, [isVirtualized]);

  // Keep active keyboard-selected asset visible inside the scroll container
  useEffect(() => {
    const el = listRef.current;
    if (!el || !activeAssetId) return;

    if (isVirtualized) {
      const idx = assets.findIndex((a) => a.assetId === activeAssetId);
      if (idx >= 0) {
        const rowTop = idx * VIRTUAL_ROW_HEIGHT_PX;
        const rowBottom = rowTop + VIRTUAL_ROW_HEIGHT_PX;
        const height = el.clientHeight > 0 ? el.clientHeight : viewportHeight;
        if (rowTop < el.scrollTop) {
          el.scrollTop = rowTop;
          setScrollTop(rowTop);
        } else if (rowBottom > el.scrollTop + height) {
          const nextTop = rowBottom - height;
          el.scrollTop = nextTop;
          setScrollTop(nextTop);
        }
      }
      return;
    }

    const activeOption = el.querySelector<HTMLElement>('[aria-selected="true"]');
    activeOption?.scrollIntoView?.({ block: 'nearest' });
  }, [activeAssetId, assets, isVirtualized, viewportHeight]);

  const progressPercent =
    stats.totalCount > 0 ? Math.round((stats.doneCount / stats.totalCount) * 100) : 0;

  let startIndex = 0;
  let endIndex = assets.length;
  let paddingTop = 0;
  let paddingBottom = 0;

  if (isVirtualized) {
    startIndex = Math.max(0, Math.floor(scrollTop / VIRTUAL_ROW_HEIGHT_PX) - VIRTUAL_OVERSCAN_ROWS);
    endIndex = Math.min(
      assets.length,
      Math.ceil((scrollTop + viewportHeight) / VIRTUAL_ROW_HEIGHT_PX) + VIRTUAL_OVERSCAN_ROWS
    );
    paddingTop = startIndex * VIRTUAL_ROW_HEIGHT_PX;
    paddingBottom = (assets.length - endIndex) * VIRTUAL_ROW_HEIGHT_PX;
  }

  const visibleAssets = isVirtualized ? assets.slice(startIndex, endIndex) : assets;

  return (
    <aside
      data-testid="asset-list-pane"
      style={{ width: `${widthPx}px` }}
      className="flex-shrink-0 flex flex-col bg-white border-r border-slate-200 h-full overflow-hidden"
    >
      {/* Progress Header */}
      <div className="p-3.5 border-b border-slate-200 bg-slate-50/70 space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
            Assets
          </h2>
          <span
            data-testid="workspace-done-count"
            className="text-xs font-semibold text-slate-800 font-mono"
          >
            {stats.doneCount} of {stats.totalCount} done
          </span>
        </div>

        <div className="w-full bg-slate-200 rounded-full h-1.5 overflow-hidden">
          <div
            className="bg-emerald-600 h-1.5 rounded-full transition-all duration-200"
            style={{ width: `${progressPercent}%` }}
          />
        </div>

        {/* Filters */}
        <div className="grid grid-cols-2 gap-1.5 pt-1">
          <div>
            <label htmlFor="asset-status-filter" className="sr-only">
              Filter by status
            </label>
            <select
              id="asset-status-filter"
              data-testid="asset-status-filter"
              value={statusFilter}
              onChange={(e) => onStatusFilterChange(e.target.value as TaggingFilterStatus)}
              className="w-full text-xs border border-slate-300 rounded px-2 py-1 bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-slate-900"
            >
              <option value="all">All states</option>
              <option value="not_done">Not done</option>
              <option value="untagged">Untagged</option>
              <option value="tagged">Tagged</option>
              <option value="bystanders">Has bystanders</option>
              <option value="bystander_only">Bystander only</option>
              <option value="no_person">No person</option>
              <option value="missing">Missing</option>
              <option value="changed">Changed</option>
              <option value="ineligible">Tag not eligible</option>
              <option value="deleted">Deleted</option>
            </select>
          </div>

          <div>
            <label htmlFor="asset-type-filter" className="sr-only">
              Filter by type
            </label>
            <select
              id="asset-type-filter"
              data-testid="asset-type-filter"
              value={typeFilter}
              onChange={(e) => onTypeFilterChange(e.target.value as TaggingFilterType)}
              className="w-full text-xs border border-slate-300 rounded px-2 py-1 bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-slate-900"
            >
              <option value="all">All types</option>
              <option value="image">Image</option>
              <option value="video">Video</option>
              <option value="audio">Audio</option>
              <option value="sensor">Sensor</option>
              <option value="document">Document</option>
              <option value="other">Other</option>
            </select>
          </div>
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2 pointer-events-none" />
          <input
            type="search"
            data-testid="asset-search-input"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder="Filter file path..."
            aria-label="Filter asset list by file path"
            className="w-full pl-8 pr-2.5 py-1 text-xs border border-slate-300 rounded bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-slate-900"
          />
        </div>
      </div>

      {/* Asset Items List */}
      <div
        ref={listRef}
        role={assets.length > 0 ? 'listbox' : undefined}
        aria-multiselectable={selectionMode && assets.length > 0 ? true : undefined}
        aria-label={selectionMode ? 'Collection assets, select several' : 'Collection assets'}
        data-testid="workspace-asset-list"
        onScroll={isVirtualized ? (e) => setScrollTop(e.currentTarget.scrollTop) : undefined}
        style={isVirtualized ? { paddingTop: `${paddingTop}px`, paddingBottom: `${paddingBottom}px` } : undefined}
        className="flex-1 overflow-y-auto divide-y divide-slate-100"
      >
        {assets.length === 0 ? (
          <div className="p-6 text-center space-y-2">
            <Filter className="w-6 h-6 text-slate-500 mx-auto" />
            <p className="text-xs text-slate-600">No assets match active filters.</p>
            <button
              type="button"
              data-testid="clear-asset-filters-btn"
              onClick={onClearFilters}
              className="text-xs font-medium text-sky-800 hover:underline focus:outline-none focus:ring-2 focus:ring-slate-900 rounded px-1"
            >
              Clear filters
            </button>
          </div>
        ) : (
          visibleAssets.map((asset) => (
            <AssetListRow
              key={asset.assetId}
              asset={asset}
              file={fileLookup.get(asset.assetId)}
              isSelected={
                selectionMode
                  ? Boolean(bulkSelectedIds?.has(asset.assetId))
                  : asset.assetId === activeAssetId
              }
              isActive={asset.assetId === activeAssetId}
              bulkSelected={selectionMode ? Boolean(bulkSelectedIds?.has(asset.assetId)) : undefined}
              fixedHeightPx={isVirtualized ? VIRTUAL_ROW_HEIGHT_PX : undefined}
              personEligibility={personEligibility}
              onSelectAsset={selectionMode && onToggleBulkSelect ? onToggleBulkSelect : onSelectAsset}
            />
          ))
        )}
      </div>
    </aside>
  );
};
