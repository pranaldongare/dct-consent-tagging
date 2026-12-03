import type { AssetType } from '../folder';
import type {
  AssetStatusInfo,
  AssetTagState,
  PeoplePanelPrompt,
  TaggingFilterStatus,
  TaggingFilterType,
  WorkspaceStats,
} from './types';

/**
 * The person_ids on the currently loaded consented list. When it is undefined (no list loaded)
 * no tag is treated as withdrawn.
 */
export type KnownPersonIds = ReadonlySet<string>;

export function buildKnownPersonIds(
  list: { people: ReadonlyArray<{ personId: string }> } | null | undefined
): KnownPersonIds | undefined {
  if (!list) {
    return undefined;
  }
  return new Set(list.people.map((person) => person.personId));
}

/**
 * Tagged person_ids that are no longer on the loaded consented list, e.g. because the person
 * withdrew consent and a fresh list was imported. Such a tag would fail E04 on save.
 */
export function getWithdrawnPersonIds(
  asset: AssetTagState,
  knownPersonIds?: KnownPersonIds
): string[] {
  if (!knownPersonIds || asset.state === 'deleted') {
    return [];
  }
  return asset.personIds.filter((personId) => !knownPersonIds.has(personId));
}

export function hasWithdrawnPersons(
  asset: AssetTagState,
  knownPersonIds?: KnownPersonIds
): boolean {
  return getWithdrawnPersonIds(asset, knownPersonIds).length > 0;
}

export function isMediaReviewType(assetType: AssetType): boolean {
  return assetType === 'video' || assetType === 'audio';
}

export function isMediaReviewSatisfied(asset: AssetTagState): boolean {
  if (!isMediaReviewType(asset.assetType)) {
    return true;
  }
  return asset.reviewedToEnd || asset.externalReviewConfirmed;
}

export function isBystanderOnly(asset: AssetTagState): boolean {
  return asset.personIds.length === 0 && asset.bystanderCount > 0 && !asset.noPerson;
}

export function isAssetDone(asset: AssetTagState, knownPersonIds?: KnownPersonIds): boolean {
  if (asset.state === 'deleted') {
    return true;
  }
  if (asset.presenceStatus === 'missing' || asset.presenceStatus === 'changed') {
    return false;
  }
  if (hasWithdrawnPersons(asset, knownPersonIds)) {
    return false;
  }
  if (isBystanderOnly(asset)) {
    return false;
  }
  const hasValidTagDecision = asset.personIds.length > 0 || asset.noPerson;
  if (!hasValidTagDecision) {
    return false;
  }
  return isMediaReviewSatisfied(asset);
}

export function getAssetStatusInfo(
  asset: AssetTagState,
  knownPersonIds?: KnownPersonIds
): AssetStatusInfo {
  const hasBystanders = asset.bystanderCount > 0;
  const done = isAssetDone(asset, knownPersonIds);

  if (asset.state === 'deleted') {
    return {
      primaryStatus: 'deleted',
      label: 'deleted',
      variant: 'neutral',
      isDone: true,
      hasBystanders: false,
    };
  }

  if (asset.presenceStatus === 'missing') {
    return {
      primaryStatus: 'missing',
      label: 'missing',
      variant: 'error',
      isDone: false,
      hasBystanders,
    };
  }

  if (asset.presenceStatus === 'changed') {
    return {
      primaryStatus: 'changed',
      label: 'changed — check tags',
      variant: 'warning',
      isDone: false,
      hasBystanders,
    };
  }

  if (hasWithdrawnPersons(asset, knownPersonIds)) {
    return {
      primaryStatus: 'withdrawn',
      label: 'not on current list — reset tags',
      variant: 'error',
      isDone: false,
      hasBystanders,
    };
  }

  if (isBystanderOnly(asset)) {
    return {
      primaryStatus: 'bystander_only',
      label: 'bystander only — delete this file',
      variant: 'error',
      isDone: false,
      hasBystanders: true,
    };
  }

  if (isMediaReviewType(asset.assetType) && !isMediaReviewSatisfied(asset)) {
    return {
      primaryStatus: 'not_fully_reviewed',
      label: 'not fully reviewed',
      variant: 'warning',
      isDone: false,
      hasBystanders,
    };
  }

  if (asset.personIds.length > 0) {
    return {
      primaryStatus: 'tagged',
      label: `tagged (${asset.personIds.length})`,
      variant: hasBystanders ? 'warning' : 'done',
      isDone: done,
      hasBystanders,
    };
  }

  if (asset.noPerson) {
    return {
      primaryStatus: 'no_person',
      label: 'no person',
      variant: 'done',
      isDone: done,
      hasBystanders: false,
    };
  }

  return {
    primaryStatus: 'untagged',
    label: 'untagged',
    variant: 'neutral',
    isDone: false,
    hasBystanders: false,
  };
}

export function matchesStatusFilter(
  asset: AssetTagState,
  statusFilter: TaggingFilterStatus,
  knownPersonIds?: KnownPersonIds
): boolean {
  switch (statusFilter) {
    case 'all':
      return true;
    case 'not_done':
      return !isAssetDone(asset, knownPersonIds);
    case 'untagged':
      return (
        asset.state === 'active' &&
        asset.presenceStatus !== 'missing' &&
        asset.personIds.length === 0 &&
        asset.bystanderCount === 0 &&
        !asset.noPerson
      );
    case 'tagged':
      return asset.state === 'active' && asset.personIds.length > 0;
    case 'bystanders':
      return asset.state === 'active' && asset.bystanderCount > 0;
    case 'bystander_only':
      return asset.state === 'active' && isBystanderOnly(asset);
    case 'no_person':
      return asset.state === 'active' && asset.noPerson;
    case 'missing':
      return asset.state === 'active' && asset.presenceStatus === 'missing';
    case 'changed':
      return asset.state === 'active' && asset.presenceStatus === 'changed';
    case 'withdrawn':
      return asset.state === 'active' && hasWithdrawnPersons(asset, knownPersonIds);
    case 'deleted':
      return asset.state === 'deleted';
  }
}

export function filterWorkspaceAssets(
  assets: AssetTagState[],
  statusFilter: TaggingFilterStatus,
  typeFilter: TaggingFilterType,
  searchQuery: string,
  knownPersonIds?: KnownPersonIds
): AssetTagState[] {
  const q = searchQuery.trim().toLowerCase();

  return assets.filter((asset) => {
    if (typeFilter !== 'all' && asset.assetType !== typeFilter) {
      return false;
    }
    if (!matchesStatusFilter(asset, statusFilter, knownPersonIds)) {
      return false;
    }
    if (q && !asset.assetId.toLowerCase().includes(q)) {
      return false;
    }
    return true;
  });
}

export function computeWorkspaceStats(
  assets: AssetTagState[],
  knownPersonIds?: KnownPersonIds
): WorkspaceStats {
  let doneCount = 0;
  let untaggedCount = 0;
  let taggedCount = 0;
  let noPersonCount = 0;
  let bystanderCount = 0;
  let bystanderOnlyCount = 0;
  let notReviewedCount = 0;
  let missingCount = 0;
  let changedCount = 0;
  let withdrawnCount = 0;
  let deletedCount = 0;

  for (const asset of assets) {
    if (asset.state === 'deleted') {
      deletedCount++;
      doneCount++;
      continue;
    }
    if (asset.presenceStatus === 'missing') {
      missingCount++;
    }
    if (asset.presenceStatus === 'changed') {
      changedCount++;
    }
    if (hasWithdrawnPersons(asset, knownPersonIds)) {
      withdrawnCount++;
    }
    if (isAssetDone(asset, knownPersonIds)) {
      doneCount++;
    }
    if (isMediaReviewType(asset.assetType) && !isMediaReviewSatisfied(asset)) {
      notReviewedCount++;
    }
    if (isBystanderOnly(asset)) {
      bystanderOnlyCount++;
    }
    if (asset.bystanderCount > 0) {
      bystanderCount++;
    }
    if (asset.personIds.length > 0) {
      taggedCount++;
    } else if (asset.noPerson) {
      noPersonCount++;
    } else if (asset.bystanderCount === 0 && asset.presenceStatus !== 'missing') {
      untaggedCount++;
    }
  }

  return {
    totalCount: assets.length,
    doneCount,
    untaggedCount,
    taggedCount,
    noPersonCount,
    bystanderCount,
    bystanderOnlyCount,
    notReviewedCount,
    missingCount,
    changedCount,
    withdrawnCount,
    deletedCount,
  };
}

export function getPeoplePanelPrompt(assetType: AssetType): PeoplePanelPrompt {
  switch (assetType) {
    case 'image':
      return {
        heading: 'People visible in this image',
        bystanderHint:
          'Count as a bystander anyone visible who is not on the list or cannot be identified.',
      };
    case 'video':
      return {
        heading: 'People visible or heard in this video',
        bystanderHint:
          'Count as a bystander anyone visible or heard at any point who is not on the list.',
      };
    case 'audio':
      return {
        heading: 'People heard in this recording',
        bystanderHint:
          'Count as a bystander anyone heard in this recording who is not on the list or cannot be identified.',
      };
    case 'sensor':
      return {
        heading: 'People who wore or were measured by the device',
        bystanderHint:
          'Sensors typically record one person; use "No person in this asset" for environmental sensors.',
      };
    case 'document':
      return {
        heading: 'People named, pictured, or identifiable in this document',
        bystanderHint:
          'Count as a bystander anyone identifiable in this document who is not on the list.',
      };
    case 'other':
      return {
        heading: 'People in this file in any identifiable way',
        bystanderHint:
          'Count as a bystander anyone identifiable in this file who is not on the list.',
      };
  }
}
