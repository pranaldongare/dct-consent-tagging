import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import fs from 'node:fs';
import path from 'node:path';
import App from '@/app/App';
import type { IngestedAsset, WorkerInboundMessage, WorkerOutboundMessage } from '@/folder';
import { computeSha256 } from '@/folder/sha256';
import {
  INITIAL_TAGGING_WORKSPACE_STATE,
  MAX_BYSTANDER_COUNT,
  taggingReducer,
} from '@/tagging/reducer';
import {
  buildPersonEligibility,
  computeWorkspaceStats,
  filterWorkspaceAssets,
  getAssetStatusInfo,
  getIneligiblePersonIds,
  getIneligibleTags,
  isAssetDone,
  isBystanderOnly,
} from '@/tagging/selectors';
import type { TaggingWorkspaceState } from '@/tagging/types';
import { createMockDirectoryHandle, type MockFileEntry } from '../folder/mockFileSystem';

// Synthetic ids from docs/consent-tagging/examples/consented_list.sample.csv
const PERSON_001 = '3f1c9d2a-1b2c-4d3e-8f4a-5b6c7d8e9fa1';
const PERSON_002 = '7a44b1c2-d3e4-4f50-9a6b-7c8d9e0f1ab2';

function makeAsset(assetId: string): IngestedAsset {
  return {
    assetId,
    file: new File(['bytes'], assetId),
    handle: {} as FileSystemFileHandle,
    assetType: 'image',
    sizeBytes: 128,
    capturedAt: '2026-11-04T06:02:11Z',
    captureTimeSource: 'last_modified',
  };
}

function tagged(): TaggingWorkspaceState {
  let state = taggingReducer(INITIAL_TAGGING_WORKSPACE_STATE, {
    type: 'SYNC_ASSETS',
    assets: [makeAsset('IMG-0001.png'), makeAsset('IMG-0002.png'), makeAsset('IMG-0003.png')],
    resetTags: true,
  });
  // IMG-0001: 001 and 002; IMG-0002: 001 alone; IMG-0003: 002 alone
  state = taggingReducer(state, { type: 'ADD_PERSON_TAG', assetId: 'IMG-0001.png', personId: PERSON_001 });
  state = taggingReducer(state, { type: 'ADD_PERSON_TAG', assetId: 'IMG-0001.png', personId: PERSON_002 });
  state = taggingReducer(state, { type: 'ADD_PERSON_TAG', assetId: 'IMG-0002.png', personId: PERSON_001 });
  state = taggingReducer(state, { type: 'ADD_PERSON_TAG', assetId: 'IMG-0003.png', personId: PERSON_002 });
  return state;
}

function asset(state: TaggingWorkspaceState, assetId: string) {
  const found = state.assets.find((a) => a.assetId === assetId);
  if (!found) throw new Error(`missing ${assetId}`);
  return found;
}

describe('Participants no longer on the consented list — selectors and reducer', () => {
  // A fresh list where Person 001 has withdrawn and so is absent.
  const freshList = buildPersonEligibility({ people: [{ personId: PERSON_002, isMinor: false }] });

  it('flags tags whose person_id is not on the loaded list, and only when a list is loaded', () => {
    const state = tagged();
    expect(getIneligiblePersonIds(asset(state, 'IMG-0001.png'), freshList)).toEqual([PERSON_001]);
    expect(getIneligiblePersonIds(asset(state, 'IMG-0003.png'), freshList)).toEqual([]);
    expect(getIneligiblePersonIds(asset(state, 'IMG-0001.png'), undefined)).toEqual([]);

    const info = getAssetStatusInfo(asset(state, 'IMG-0001.png'), freshList);
    expect(info.primaryStatus).toBe('ineligible');
    expect(info.label).toBe('tag not eligible — reset tags');
    expect(info.isDone).toBe(false);
    expect(isAssetDone(asset(state, 'IMG-0001.png'), freshList)).toBe(false);
    expect(isAssetDone(asset(state, 'IMG-0001.png'))).toBe(true); // unchanged without a list

    const stats = computeWorkspaceStats(state.assets, freshList);
    expect(stats.ineligibleCount).toBe(2);
    expect(stats.doneCount).toBe(1);
    expect(
      filterWorkspaceAssets(state.assets, 'ineligible', 'all', '', freshList).map((a) => a.assetId)
    ).toEqual(['IMG-0001.png', 'IMG-0002.png']);
  });

  it('reset removes the withdrawn tag, keeps the others and counts a bystander per removed person', () => {
    let state = tagged();
    state = taggingReducer(state, {
      type: 'RESET_INELIGIBLE_TAGS',
      resets: [
        { assetId: 'IMG-0001.png', personIds: [PERSON_001] },
        { assetId: 'IMG-0002.png', personIds: [PERSON_001] },
      ],
    });

    expect(asset(state, 'IMG-0001.png').personIds).toEqual([PERSON_002]);
    expect(asset(state, 'IMG-0001.png').bystanderCount).toBe(1);
    expect(isAssetDone(asset(state, 'IMG-0001.png'), freshList)).toBe(true);

    // The withdrawn person was the only one: the asset is now bystander-only and never done (R-20)
    expect(asset(state, 'IMG-0002.png').personIds).toEqual([]);
    expect(asset(state, 'IMG-0002.png').bystanderCount).toBe(1);
    expect(isBystanderOnly(asset(state, 'IMG-0002.png'))).toBe(true);
    expect(isAssetDone(asset(state, 'IMG-0002.png'), freshList)).toBe(false);

    expect(asset(state, 'IMG-0003.png')).toEqual(asset(tagged(), 'IMG-0003.png'));
    expect(computeWorkspaceStats(state.assets, freshList).ineligibleCount).toBe(0);
  });

  it('adds to an existing bystander count, capped at the maximum', () => {
    let state = tagged();
    state = taggingReducer(state, { type: 'SET_BYSTANDER_COUNT', assetId: 'IMG-0001.png', count: 2 });
    state = taggingReducer(state, {
      type: 'RESET_INELIGIBLE_TAGS',
      resets: [{ assetId: 'IMG-0001.png', personIds: [PERSON_001] }],
    });
    expect(asset(state, 'IMG-0001.png').bystanderCount).toBe(3);

    state = taggingReducer(state, {
      type: 'SET_BYSTANDER_COUNT',
      assetId: 'IMG-0003.png',
      count: MAX_BYSTANDER_COUNT,
    });
    state = taggingReducer(state, {
      type: 'RESET_INELIGIBLE_TAGS',
      resets: [{ assetId: 'IMG-0003.png', personIds: [PERSON_002] }],
    });
    expect(asset(state, 'IMG-0003.png').bystanderCount).toBe(MAX_BYSTANDER_COUNT);
  });

  it('is a no-op for unknown assets, untagged people and deleted assets', () => {
    let state = tagged();
    const before = state;
    state = taggingReducer(state, {
      type: 'RESET_INELIGIBLE_TAGS',
      resets: [
        { assetId: 'NOPE.png', personIds: [PERSON_001] },
        { assetId: 'IMG-0003.png', personIds: [PERSON_001] },
      ],
    });
    expect(state).toBe(before);

    state = taggingReducer(state, { type: 'MARK_ASSETS_DELETED', assetIds: ['IMG-0002.png'] });
    const afterDelete = state;
    state = taggingReducer(state, {
      type: 'RESET_INELIGIBLE_TAGS',
      resets: [{ assetId: 'IMG-0002.png', personIds: [PERSON_001] }],
    });
    expect(state).toBe(afterDelete);
  });
});

describe('Tags that became ineligible while the person is still on the list (R-42)', () => {
  // IMG assets in tagged() are captured 2026-11-04T06:02:11Z.
  it('flags a person now marked a minor, and one whose consent expired before capture', () => {
    const state = tagged();
    const eligibility = buildPersonEligibility({
      people: [
        { personId: PERSON_001, isMinor: true },
        { personId: PERSON_002, isMinor: false, consentExpiresAt: '2026-11-04T00:00:00Z' },
      ],
    });
    expect(getIneligibleTags(asset(state, 'IMG-0001.png'), eligibility)).toEqual([
      { personId: PERSON_001, reason: 'minor' },
      { personId: PERSON_002, reason: 'consent_expired' },
    ]);
    expect(getAssetStatusInfo(asset(state, 'IMG-0001.png'), eligibility).primaryStatus).toBe(
      'ineligible'
    );
  });

  it('does not flag a consent that expires after capture, nor the list window', () => {
    const state = tagged();
    const eligibility = buildPersonEligibility({
      people: [
        { personId: PERSON_001, isMinor: false, consentExpiresAt: '2026-11-04T06:02:12Z' },
        { personId: PERSON_002, isMinor: false },
      ],
    });
    expect(getIneligibleTags(asset(state, 'IMG-0001.png'), eligibility)).toEqual([]);
    expect(isAssetDone(asset(state, 'IMG-0001.png'), eligibility)).toBe(true);
  });

  it('expiry exactly at capture counts as expired, as in the validator (E07)', () => {
    const state = tagged();
    const eligibility = buildPersonEligibility({
      people: [
        { personId: PERSON_001, isMinor: false, consentExpiresAt: '2026-11-04T06:02:11Z' },
        { personId: PERSON_002, isMinor: false },
      ],
    });
    expect(getIneligibleTags(asset(state, 'IMG-0002.png'), eligibility)).toEqual([
      { personId: PERSON_001, reason: 'consent_expired' },
    ]);
  });
});

describe('Participants no longer on the consented list — workspace flow', () => {
  const sampleDir = path.resolve(
    __dirname,
    '../../../docs/consent-tagging/examples/sample-collection'
  );
  const sampleListCsv = fs.readFileSync(
    path.resolve(__dirname, '../../../docs/consent-tagging/examples/consented_list.sample.csv'),
    'utf8'
  );
  // The same project's list re-issued after Person 001 withdrew: their row is gone.
  const freshListCsv = sampleListCsv
    .split('\n')
    .filter((line) => !line.includes(PERSON_001))
    .join('\n');

  class MockWorker {
    onmessage: ((e: MessageEvent<WorkerOutboundMessage>) => void) | null = null;
    onerror: ((e: ErrorEvent) => void) | null = null;
    postMessage(data: WorkerInboundMessage) {
      if (data.type !== 'HASH_FILE') return;
      setTimeout(async () => {
        const ab = await data.file.arrayBuffer();
        this.onmessage?.({
          data: {
            type: 'DONE',
            jobId: data.jobId,
            assetId: data.assetId,
            sha256: computeSha256(new Uint8Array(ab)),
            totalBytes: data.file.size,
            durationMs: 1,
          },
        } as MessageEvent<WorkerOutboundMessage>);
      }, 5);
    }
    terminate() {}
  }

  function sampleEntries(): MockFileEntry[] {
    return ['IMG-0001.png', 'IMG-0002.png', 'IMG-0003.png', 'IMG-0004.png'].map((name) => {
      const buf = fs.readFileSync(path.join(sampleDir, name));
      return {
        kind: 'file',
        name,
        content: new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)),
        lastModified: Date.UTC(2026, 10, 4, 6, 2, 11),
      };
    });
  }

  async function loadList(user: ReturnType<typeof userEvent.setup>, csv: string, name: string) {
    await user.upload(
      await screen.findByTestId('consented-list-input'),
      new File([csv], name, { type: 'text/csv' })
    );
    await waitFor(() => expect(screen.getByTestId('proceed-button')).not.toBeDisabled());
    await user.click(screen.getByTestId('proceed-button'));
    expect(screen.getByTestId('tagging-workspace')).toBeInTheDocument();
  }

  async function tagPerson(
    user: ReturnType<typeof userEvent.setup>,
    assetId: string,
    personId: string
  ) {
    await user.click(screen.getByTestId(`workspace-asset-item-${assetId}`));
    await user.click(screen.getByTestId(`select-person-btn-${personId}`));
  }

  beforeEach(() => {
    vi.setSystemTime(new Date('2026-11-05T12:00:00Z'));
    vi.stubGlobal('Worker', MockWorker);
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:mock-object-url'),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('flags a withdrawn participant after a fresh list import and resets only after confirmation', async () => {
    const user = userEvent.setup();
    window.showDirectoryPicker = vi
      .fn()
      .mockResolvedValue(createMockDirectoryHandle('sample-collection', sampleEntries()));
    render(<App />);
    await user.click(screen.getByTestId('open-folder-button'));
    await waitFor(() =>
      expect(screen.getByTestId('folder-name')).toHaveTextContent(/sample-collection/)
    );

    // 1. Person 001 gives consent and is tagged.
    await loadList(user, sampleListCsv, 'consented_list.sample.csv');
    await tagPerson(user, 'IMG-0001.png', PERSON_001);
    await tagPerson(user, 'IMG-0001.png', PERSON_002);
    await tagPerson(user, 'IMG-0002.png', PERSON_001);
    await tagPerson(user, 'IMG-0003.png', PERSON_002);
    expect(screen.queryByTestId('ineligible-batch-banner')).not.toBeInTheDocument();

    // 2-3. A fresh list is imported in which Person 001 has withdrawn.
    await user.click(screen.getByTestId('back-to-start-btn'));
    await loadList(user, freshListCsv, 'consented_list.fresh.csv');

    // 4. The app flags it instead of showing a generic "Participant" chip.
    const banner = screen.getByTestId('ineligible-batch-banner');
    expect(within(banner).getByTestId('ineligible-batch-summary')).toHaveTextContent(
      /2 assets have 2 tagged participants who are no longer eligible: not on the current consented list/
    );
    expect(screen.getByTestId('workspace-asset-status-IMG-0001.png')).toHaveTextContent(
      'tag not eligible — reset tags'
    );
    expect(screen.getByTestId('workspace-asset-status-IMG-0002.png')).toHaveTextContent(
      'tag not eligible — reset tags'
    );
    expect(screen.getByTestId('workspace-asset-status-IMG-0003.png')).toHaveTextContent('tagged (1)');

    await user.click(screen.getByTestId('workspace-asset-item-IMG-0001.png'));
    const chip = screen.getByTestId(`selected-person-chip-${PERSON_001}`);
    expect(chip).toHaveTextContent('Not on current list');
    expect(screen.queryByText('Participant')).not.toBeInTheDocument();
    // The flagged tag cannot be dropped silently with the chip's remove button.
    expect(screen.queryByTestId(`remove-person-btn-${PERSON_001}`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`remove-person-btn-${PERSON_002}`)).toBeInTheDocument();

    // Per-asset reset: cancelling changes nothing.
    await user.click(screen.getByTestId('ineligible-reset-btn'));
    await user.click(screen.getByTestId('ineligible-reset-cancel-btn'));
    expect(screen.getByTestId(`selected-person-chip-${PERSON_001}`)).toBeInTheDocument();
    expect(screen.getByTestId('bystander-count-value')).toHaveTextContent('0');

    // Confirming removes the tag, keeps Person 002, and records one bystander.
    await user.click(screen.getByTestId('ineligible-reset-btn'));
    await user.click(screen.getByTestId('ineligible-reset-confirm-btn'));
    expect(screen.queryByTestId(`selected-person-chip-${PERSON_001}`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`selected-person-chip-${PERSON_002}`)).toBeInTheDocument();
    expect(screen.getByTestId('bystander-count-value')).toHaveTextContent('1');
    expect(screen.queryByTestId('ineligible-persons-alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('ineligible-batch-summary')).toHaveTextContent(
      /^1 asset has 1 tagged participant who is no longer eligible/
    );

    // Batch reset for the rest, again only after confirmation.
    await user.click(screen.getByTestId('ineligible-batch-reset-btn'));
    expect(screen.getByTestId('workspace-asset-status-IMG-0002.png')).toHaveTextContent(
      'tag not eligible — reset tags'
    );
    await user.click(screen.getByTestId('ineligible-batch-confirm-btn'));
    expect(screen.queryByTestId('ineligible-batch-banner')).not.toBeInTheDocument();

    // Person 001 was the only one in IMG-0002: it is now bystander-only, never done (R-20).
    expect(screen.getByTestId('workspace-asset-status-IMG-0002.png')).toHaveTextContent(
      'bystander only — delete this file'
    );
    expect(screen.getByTestId('workspace-asset-status-IMG-0003.png')).toHaveTextContent('tagged (1)');
  });

  it('flags a tagged person the fresh list now marks as a minor, with the reason on the chip', async () => {
    const user = userEvent.setup();
    window.showDirectoryPicker = vi
      .fn()
      .mockResolvedValue(createMockDirectoryHandle('sample-collection', sampleEntries()));
    render(<App />);
    await user.click(screen.getByTestId('open-folder-button'));
    await waitFor(() =>
      expect(screen.getByTestId('folder-name')).toHaveTextContent(/sample-collection/)
    );
    await loadList(user, sampleListCsv, 'consented_list.sample.csv');
    await tagPerson(user, 'IMG-0001.png', PERSON_001);
    await tagPerson(user, 'IMG-0001.png', PERSON_002);

    const minorListCsv = sampleListCsv
      .split('\n')
      .map((line) => (line.includes(PERSON_001) ? line.replace(',false,', ',true,') : line))
      .join('\n');
    await user.click(screen.getByTestId('back-to-start-btn'));
    await loadList(user, minorListCsv, 'consented_list.minor.csv');

    await user.click(screen.getByTestId('workspace-asset-item-IMG-0001.png'));
    const chip = screen.getByTestId(`selected-person-chip-${PERSON_001}`);
    expect(chip).toHaveAttribute('data-ineligible', 'minor');
    expect(chip).toHaveTextContent('Minor — not eligible');
    expect(screen.queryByTestId(`remove-person-btn-${PERSON_001}`)).not.toBeInTheDocument();

    await user.click(screen.getByTestId('ineligible-reset-btn'));
    await user.click(screen.getByTestId('ineligible-reset-confirm-btn'));
    expect(screen.queryByTestId(`selected-person-chip-${PERSON_001}`)).not.toBeInTheDocument();
    expect(screen.getByTestId('bystander-count-value')).toHaveTextContent('1');
  });

});
