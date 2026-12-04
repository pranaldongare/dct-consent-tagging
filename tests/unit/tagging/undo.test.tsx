import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '@/app/App';
import {
  INITIAL_TAGGING_WORKSPACE_STATE,
  UNDO_LIMIT,
  taggingReducer,
  type AssetTagState,
  type TaggingAction,
  type TaggingWorkspaceState,
} from '@/tagging';
import {
  MemoryFolder,
  PERSON_001,
  PERSON_002,
  SAMPLE_LIST_CSV,
  stubBrowserGlobals,
} from '../helpers/dctTestKit';

function asset(assetId: string, overrides: Partial<AssetTagState> = {}): AssetTagState {
  return {
    assetId,
    assetType: 'image',
    capturedAt: '2026-11-04T06:02:11Z',
    captureTimeSource: 'last_modified',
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

const start = (): TaggingWorkspaceState => ({
  ...INITIAL_TAGGING_WORKSPACE_STATE,
  assets: [asset('A.png'), asset('B.png')],
  activeAssetId: 'B.png',
});

const run = (state: TaggingWorkspaceState, ...actions: TaggingAction[]) =>
  actions.reduce(taggingReducer, state);

describe('R-50: undo — reducer', () => {
  it('takes back tagging changes one at a time, newest first', () => {
    let state = run(
      start(),
      { type: 'ADD_PERSON_TAG', assetId: 'A.png', personId: PERSON_001 },
      { type: 'INCREMENT_BYSTANDER', assetId: 'A.png' },
      { type: 'TOGGLE_NO_PERSON', assetId: 'B.png' }
    );
    expect(state.undoStack).toHaveLength(3);

    state = run(state, { type: 'UNDO' });
    expect(state.assets[1]?.noPerson).toBe(false);
    state = run(state, { type: 'UNDO' });
    expect(state.assets[0]).toMatchObject({ personIds: [PERSON_001], bystanderCount: 0 });
    // Undo shows the asset it changed
    expect(state.activeAssetId).toBe('A.png');
    state = run(state, { type: 'UNDO' }, { type: 'UNDO' });
    expect(state.assets[0]?.personIds).toEqual([]);
    expect(state.undoStack).toEqual([]);
  });

  it('records nothing for changes that did nothing, and keeps at most the limit', () => {
    let state = run(start(), { type: 'DECREMENT_BYSTANDER', assetId: 'A.png' });
    expect(state.undoStack ?? []).toHaveLength(0);
    for (let i = 0; i < UNDO_LIMIT + 5; i += 1) {
      state = run(state, { type: 'TOGGLE_NO_PERSON', assetId: 'A.png' });
    }
    expect(state.undoStack).toHaveLength(UNDO_LIMIT);
  });

  it('is cleared by a save that holds assets, a deletion, a redaction and a new folder', () => {
    const tagged = run(start(), { type: 'INCREMENT_BYSTANDER', assetId: 'A.png' });
    const clearing: TaggingAction[] = [
      { type: 'MARK_ASSETS_HELD_FROM_SAVE', assetIds: ['A.png'] },
      { type: 'MARK_ASSETS_DELETED', assetIds: ['B.png'] },
      { type: 'APPLY_ASSET_REDACTION', assetId: 'A.png', newSha256: 'b'.repeat(64) },
      { type: 'SYNC_ASSETS', assets: [], resetTags: true },
    ];
    for (const action of clearing) {
      expect(run(tagged, action).undoStack ?? []).toHaveLength(0);
    }
    // A held asset keeps its bystander even if an older entry would remove it (R-34)
    const held = run(tagged, { type: 'MARK_ASSETS_HELD_FROM_SAVE', assetIds: ['A.png'] });
    const forced = { ...held, undoStack: tagged.undoStack };
    expect(run(forced, { type: 'UNDO' }).assets[0]?.bystanderCount).toBe(1);
  });
});

describe('R-50: undo — workspace', () => {
  beforeEach(() => stubBrowserGlobals());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('undoes with the button and Ctrl+Z', async () => {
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
    expect(screen.getByTestId('undo-btn')).toBeDisabled();

    await user.click(screen.getByTestId('workspace-asset-item-IMG-0001.png'));
    await user.click(screen.getByTestId(`select-person-btn-${PERSON_001}`));
    await user.click(screen.getByTestId(`select-person-btn-${PERSON_002}`));
    expect(screen.getByTestId('undo-btn')).toHaveTextContent('Undo (2)');

    await user.click(screen.getByTestId('undo-btn'));
    expect(screen.queryByTestId(`selected-person-chip-${PERSON_002}`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`selected-person-chip-${PERSON_001}`)).toBeInTheDocument();

    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard('{Control>}z{/Control}');
    expect(screen.queryByTestId(`selected-person-chip-${PERSON_001}`)).not.toBeInTheDocument();
    expect(screen.getByTestId('undo-btn')).toBeDisabled();
  });
});
