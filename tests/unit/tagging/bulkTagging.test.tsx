import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '@/app/App';
import { loadConsentedList, type ConsentedListResult } from '@/list';
import {
  INITIAL_TAGGING_WORKSPACE_STATE,
  planTagCopy,
  previousAsset,
  taggingReducer,
  type AssetTagState,
} from '@/tagging';
import {
  MemoryFolder,
  PERSON_001,
  PERSON_002,
  PERSON_003,
  SAMPLE_LIST_CSV,
  stubBrowserGlobals,
} from '../helpers/dctTestKit';

const list = (() => {
  const result = loadConsentedList(SAMPLE_LIST_CSV);
  if (!result.success) throw new Error('sample list');
  return result.data as ConsentedListResult;
})();

function asset(assetId: string, overrides: Partial<AssetTagState> = {}): AssetTagState {
  return {
    assetId,
    assetType: 'image',
    capturedAt: '2026-11-02T06:00:00Z',
    captureTimeSource: 'exif',
    sizeBytes: 10,
    sha256: 'a'.repeat(64),
    personIds: [],
    bystanderCount: 0,
    noPerson: false,
    reviewedToEnd: false,
    externalReviewConfirmed: false,
    state: 'active',
    ...overrides,
  };
}

describe('R-51: copying tags — planning', () => {
  // Person 003's consent expires 2026-11-03
  const source = asset('SRC.png', { personIds: [PERSON_001, PERSON_003], bystanderCount: 1 });

  it('only adds, and checks each person against the target', () => {
    const targets = [
      source,
      asset('LATER.png', { capturedAt: '2026-11-04T06:00:00Z' }),
      asset('SEN.csv', { assetType: 'sensor', personIds: [PERSON_002] }),
      asset('GONE.png', { state: 'deleted' }),
      asset('EMPTY.png', { noPerson: true }),
      asset('BUSY.png', { personIds: [PERSON_002], bystanderCount: 3 }),
    ];
    const result = planTagCopy(source, targets, list);
    expect(result.plans).toEqual([
      { assetId: 'LATER.png', addPersonIds: [PERSON_001], bystanderCount: 1, noPerson: false },
      {
        assetId: 'EMPTY.png',
        addPersonIds: [PERSON_001, PERSON_003],
        bystanderCount: 1,
        noPerson: false,
      },
      {
        assetId: 'BUSY.png',
        addPersonIds: [PERSON_001, PERSON_003],
        bystanderCount: 3,
        noPerson: false,
      },
    ]);
    expect(result.skipped).toEqual([
      { assetId: 'SRC.png', reason: 'source' },
      { assetId: 'SEN.csv', reason: 'nothing_to_add' },
      { assetId: 'GONE.png', reason: 'deleted' },
    ]);
    expect(result.notAdded).toEqual([
      { assetId: 'LATER.png', personIds: [PERSON_003] },
      { assetId: 'SEN.csv', personIds: [PERSON_001, PERSON_003] },
    ]);
  });

  it('copies No person only onto untagged assets', () => {
    const result = planTagCopy(
      asset('EMPTY-ROOM.png', { noPerson: true }),
      [asset('A.png'), asset('B.png', { personIds: [PERSON_001] }), asset('C.png', { noPerson: true })],
      list
    );
    expect(result.plans.map((p) => [p.assetId, p.noPerson])).toEqual([['A.png', true]]);
    expect(result.skipped.map((s) => s.reason)).toEqual(['has_tags', 'nothing_to_add']);
  });

  it('applies the plans as one change Undo takes back', () => {
    let state = {
      ...INITIAL_TAGGING_WORKSPACE_STATE,
      assets: [source, asset('A.png'), asset('B.png', { bystanderCount: 2 })],
    };
    const { plans } = planTagCopy(source, state.assets, list);
    state = taggingReducer(state, { type: 'APPLY_TAG_COPY', plans });
    expect(state.assets[1]).toMatchObject({ personIds: [PERSON_001, PERSON_003], bystanderCount: 1 });
    expect(state.assets[2]).toMatchObject({ personIds: [PERSON_001, PERSON_003], bystanderCount: 2 });
    state = taggingReducer(state, { type: 'UNDO' });
    expect(state.assets[1]).toMatchObject({ personIds: [], bystanderCount: 0 });
    expect(state.assets[2]).toMatchObject({ personIds: [], bystanderCount: 2 });
  });

  it('finds the previous asset in the list as shown', () => {
    const shown = [asset('A.png'), asset('B.png')];
    expect(previousAsset(shown, 'B.png')?.assetId).toBe('A.png');
    expect(previousAsset(shown, 'A.png')).toBeNull();
  });
});

describe('R-51: copying tags — workspace', () => {
  beforeEach(() => stubBrowserGlobals());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function openWorkspace() {
    const user = userEvent.setup();
    const folder = MemoryFolder.withSampleImages();
    window.showDirectoryPicker = vi.fn().mockResolvedValue(folder.handle);
    render(<App />);
    await user.click(screen.getByTestId('open-folder-button'));
    await user.upload(
      await screen.findByTestId('consented-list-input'),
      new File([SAMPLE_LIST_CSV], 'consented_list.sample.csv', { type: 'text/csv' })
    );
    await waitFor(() => expect(screen.getByTestId('proceed-button')).not.toBeDisabled());
    await user.click(screen.getByTestId('proceed-button'));
    return user;
  }

  it('adds the open asset’s tags to the selected assets', async () => {
    const user = await openWorkspace();
    await user.click(screen.getByTestId('workspace-asset-item-IMG-0001.png'));
    await user.click(screen.getByTestId(`select-person-btn-${PERSON_001}`));
    await user.click(screen.getByTestId(`select-person-btn-${PERSON_002}`));

    await user.click(screen.getByTestId('select-mode-btn'));
    expect(screen.getByTestId('workspace-asset-list')).toHaveAttribute('aria-multiselectable', 'true');
    await user.click(screen.getByTestId('workspace-asset-item-IMG-0003.png'));
    await user.click(screen.getByTestId('workspace-asset-item-IMG-0004.png'));
    expect(screen.getByTestId('workspace-asset-item-IMG-0003.png')).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByTestId('bulk-selected-count')).toHaveTextContent('2 selected');
    await user.click(screen.getByTestId('bulk-apply-btn'));
    expect(screen.getByTestId('bulk-result')).toHaveTextContent('to 2 asset(s)');

    await user.click(screen.getByTestId('select-mode-btn'));
    await user.click(screen.getByTestId('workspace-asset-item-IMG-0004.png'));
    expect(screen.getByTestId(`selected-person-chip-${PERSON_002}`)).toBeInTheDocument();
    await user.click(screen.getByTestId('workspace-asset-item-IMG-0002.png'));
    expect(screen.queryByTestId(`selected-person-chip-${PERSON_001}`)).not.toBeInTheDocument();
  });

  it('copies from the previous asset with c', async () => {
    const user = await openWorkspace();
    await user.click(screen.getByTestId('workspace-asset-item-IMG-0001.png'));
    await user.click(screen.getByTestId(`select-person-btn-${PERSON_001}`));
    await user.click(screen.getByTestId('workspace-asset-item-IMG-0002.png'));
    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard('c');
    expect(screen.getByTestId(`selected-person-chip-${PERSON_001}`)).toBeInTheDocument();
    expect(screen.getByTestId('bulk-result')).toHaveTextContent('Added tags of IMG-0001.png');
  });
});
