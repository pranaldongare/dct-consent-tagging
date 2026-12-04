import type { AssetType } from '../folder';
import { evaluateSelectability } from '../list/selectability';
import type {
  AssetStatusInfo,
  AssetTagState,
  PeoplePanelPrompt,
  TaggingFilterStatus,
  TaggingFilterType,
  WorkspaceStats,
} from './types';

/** What the loaded consented list says about each person, keyed by person_id. */
export interface PersonEligibilityEntry {
  isMinor: boolean;
  consentExpiresAt?: string;
}

/**
 * The loaded consented list's people. When it is undefined (no list loaded) no tag is treated as
 * ineligible.
 */
export type PersonEligibility = ReadonlyMap<string, PersonEligibilityEntry>;

/** Why a tag already on an asset can no longer go into the sheet. */
export type IneligibleReason = 'not_on_list' | 'minor' | 'consent_expired';

export interface IneligibleTag {
  personId: string;
  reason: IneligibleReason;
}

export const INELIGIBLE_REASON_LABELS: Record<IneligibleReason, string> = {
  not_on_list: 'Not on current list',
  minor: 'Minor — not eligible',
  consent_expired: 'Consent expired before capture',
};

export function buildPersonEligibility(
  list:
    | {
        people: ReadonlyArray<{ personId: string; isMinor: boolean; consentExpiresAt?: string }>;
      }
    | null
    | undefined
): PersonEligibility | undefined {
  if (!list) {
    return undefined;
  }
  return new Map(
    list.people.map((person) => [
      person.personId,
      { isMinor: person.isMinor, consentExpiresAt: person.consentExpiresAt },
    ])
  );
}

/**
 * Tags that the loaded list no longer allows for this asset (R-42): the person is not on the list
 * (for example they withdrew and a fresh list was loaded), is marked a minor, or their consent had
 * expired at the asset's capture time. Each would fail the validator (E04/E09, E06, E07) on save.
 * `list_valid_until` is not a reason here: it concerns the asset, not the person, and needs a
 * newer list rather than a reset.
 */
export function getIneligibleTags(
  asset: AssetTagState,
  personEligibility?: PersonEligibility
): IneligibleTag[] {
  if (!personEligibility || asset.state === 'deleted') {
    return [];
  }
  const tags: IneligibleTag[] = [];
  for (const personId of asset.personIds) {
    const entry = personEligibility.get(personId);
    if (!entry) {
      tags.push({ personId, reason: 'not_on_list' });
      continue;
    }
    const result = evaluateSelectability(entry.isMinor, entry.consentExpiresAt, {
      referenceTime: asset.capturedAt,
    });
    if (result.allReasons.includes('minor')) {
      tags.push({ personId, reason: 'minor' });
    } else if (result.allReasons.includes('expired')) {
      tags.push({ personId, reason: 'consent_expired' });
    }
  }
  return tags;
}

export function getIneligiblePersonIds(
  asset: AssetTagState,
  personEligibility?: PersonEligibility
): string[] {
  return getIneligibleTags(asset, personEligibility).map((tag) => tag.personId);
}

export function hasIneligibleTags(
  asset: AssetTagState,
  personEligibility?: PersonEligibility
): boolean {
  return getIneligibleTags(asset, personEligibility).length > 0;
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

/** R-49: a sensor recording belongs to one wearer and has no bystanders. */
export const SENSOR_MAX_PEOPLE = 1;

export function isSensorFull(asset: AssetTagState): boolean {
  return asset.assetType === 'sensor' && asset.personIds.length >= SENSOR_MAX_PEOPLE;
}

/** R-49: tags a sensor recording should not have (made before the rule, or by a reset). */
export function getSensorRuleIssue(
  asset: AssetTagState
): { extraPeople: number; bystanders: number } | null {
  if (asset.assetType !== 'sensor' || asset.state === 'deleted') return null;
  const extraPeople = Math.max(0, asset.personIds.length - SENSOR_MAX_PEOPLE);
  if (extraPeople === 0 && asset.bystanderCount === 0) return null;
  return { extraPeople, bystanders: asset.bystanderCount };
}

export function isAssetDone(asset: AssetTagState, personEligibility?: PersonEligibility): boolean {
  if (asset.state === 'deleted') {
    return true;
  }
  if (asset.presenceStatus === 'missing' || asset.presenceStatus === 'changed') {
    return false;
  }
  if (hasIneligibleTags(asset, personEligibility)) {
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
  personEligibility?: PersonEligibility
): AssetStatusInfo {
  const hasBystanders = asset.bystanderCount > 0;
  const done = isAssetDone(asset, personEligibility);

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

  if (hasIneligibleTags(asset, personEligibility)) {
    return {
      primaryStatus: 'ineligible',
      label: 'tag not eligible — reset tags',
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
  personEligibility?: PersonEligibility
): boolean {
  switch (statusFilter) {
    case 'all':
      return true;
    case 'not_done':
      return !isAssetDone(asset, personEligibility);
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
    case 'ineligible':
      return asset.state === 'active' && hasIneligibleTags(asset, personEligibility);
    case 'deleted':
      return asset.state === 'deleted';
  }
}

export function filterWorkspaceAssets(
  assets: AssetTagState[],
  statusFilter: TaggingFilterStatus,
  typeFilter: TaggingFilterType,
  searchQuery: string,
  personEligibility?: PersonEligibility
): AssetTagState[] {
  const q = searchQuery.trim().toLowerCase();

  return assets.filter((asset) => {
    if (typeFilter !== 'all' && asset.assetType !== typeFilter) {
      return false;
    }
    if (!matchesStatusFilter(asset, statusFilter, personEligibility)) {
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
  personEligibility?: PersonEligibility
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
  let ineligibleCount = 0;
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
    if (hasIneligibleTags(asset, personEligibility)) {
      ineligibleCount++;
    }
    if (isAssetDone(asset, personEligibility)) {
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
    ineligibleCount,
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
