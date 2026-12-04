/**
 * R-51: copying one asset's tags to others — the assets selected in the list, or the asset after
 * the one copied from ("copy from previous asset").
 *
 * Copying only adds: people not already tagged, and the bystander count when it is higher. It
 * never removes a person or lowers a bystander count (R-05). Each person is checked against the
 * target's capture time like a manual selection (R-10–R-12), sensors keep one wearer and no added
 * bystanders (R-49), and "No person" is copied only onto assets with no tags.
 */
import { evaluateSelectability, type ConsentedListResult } from '../list';
import { MAX_BYSTANDER_COUNT } from './reducer';
import type { AssetTagState } from './types';

export interface TagCopyPlan {
  assetId: string;
  addPersonIds: string[];
  bystanderCount: number;
  noPerson: boolean;
}

export type TagCopySkipReason =
  | 'source'
  | 'deleted'
  | 'missing'
  | 'has_tags'
  | 'nothing_to_add';

export interface TagCopyResult {
  plans: TagCopyPlan[];
  skipped: { assetId: string; reason: TagCopySkipReason }[];
  /** People who could not be added to an asset: not selectable at its capture time, or a full sensor */
  notAdded: { assetId: string; personIds: string[] }[];
}

export const TAG_COPY_SKIP_LABELS: Record<TagCopySkipReason, string> = {
  source: 'the asset copied from',
  deleted: 'deleted',
  missing: 'missing',
  has_tags: 'already tagged (No person is copied only onto untagged assets)',
  nothing_to_add: 'nothing to add',
};

export function hasTagsToCopy(source: AssetTagState): boolean {
  return source.noPerson || source.personIds.length > 0 || source.bystanderCount > 0;
}

export function planTagCopy(
  source: AssetTagState,
  targets: readonly AssetTagState[],
  list: ConsentedListResult
): TagCopyResult {
  const result: TagCopyResult = { plans: [], skipped: [], notAdded: [] };
  const people = new Map(list.people.map((person) => [person.personId, person]));

  for (const target of targets) {
    if (target.assetId === source.assetId) {
      result.skipped.push({ assetId: target.assetId, reason: 'source' });
      continue;
    }
    if (target.state === 'deleted') {
      result.skipped.push({ assetId: target.assetId, reason: 'deleted' });
      continue;
    }
    if (target.presenceStatus === 'missing') {
      result.skipped.push({ assetId: target.assetId, reason: 'missing' });
      continue;
    }

    if (source.noPerson) {
      if (target.personIds.length > 0 || target.bystanderCount > 0) {
        result.skipped.push({ assetId: target.assetId, reason: 'has_tags' });
      } else if (target.noPerson) {
        result.skipped.push({ assetId: target.assetId, reason: 'nothing_to_add' });
      } else {
        result.plans.push({
          assetId: target.assetId,
          addPersonIds: [],
          bystanderCount: 0,
          noPerson: true,
        });
      }
      continue;
    }

    const isSensor = target.assetType === 'sensor';
    let freeSlots = isSensor ? Math.max(0, 1 - target.personIds.length) : Infinity;
    const addPersonIds: string[] = [];
    const notAdded: string[] = [];
    for (const personId of source.personIds) {
      if (target.personIds.includes(personId)) continue;
      const person = people.get(personId);
      const selectable =
        person !== undefined &&
        evaluateSelectability(person.isMinor, person.consentExpiresAt, {
          referenceTime: target.capturedAt,
          listValidUntil: list.listValidUntil,
        }).isSelectable;
      if (!selectable || freeSlots <= 0) {
        notAdded.push(personId);
        continue;
      }
      addPersonIds.push(personId);
      freeSlots -= 1;
    }
    if (notAdded.length > 0) result.notAdded.push({ assetId: target.assetId, personIds: notAdded });

    const bystanderCount = isSensor
      ? target.bystanderCount
      : Math.min(MAX_BYSTANDER_COUNT, Math.max(target.bystanderCount, source.bystanderCount));
    if (addPersonIds.length === 0 && bystanderCount === target.bystanderCount) {
      result.skipped.push({ assetId: target.assetId, reason: 'nothing_to_add' });
      continue;
    }
    result.plans.push({ assetId: target.assetId, addPersonIds, bystanderCount, noPerson: false });
  }
  return result;
}

/** The asset before `assetId` in the list as shown, or null. */
export function previousAsset(
  shown: readonly AssetTagState[],
  assetId: string | null
): AssetTagState | null {
  if (!assetId) return null;
  const index = shown.findIndex((asset) => asset.assetId === assetId);
  return index > 0 ? shown[index - 1] ?? null : null;
}
