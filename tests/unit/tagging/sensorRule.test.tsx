import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '@/app/App';
import {
  INITIAL_TAGGING_WORKSPACE_STATE,
  getSensorRuleIssue,
  taggingReducer,
  type AssetTagState,
  type TaggingWorkspaceState,
} from '@/tagging';
import {
  MemoryFolder,
  PERSON_001,
  PERSON_002,
  SAMPLE_LIST_CSV,
  progressJson,
  stubBrowserGlobals,
} from '../helpers/dctTestKit';

const SENSOR = 'SEN-0101.csv';
const SENSOR_CSV = 't,hr\n0,72\n1,73\n';

function sensorState(overrides: Partial<AssetTagState> = {}): TaggingWorkspaceState {
  return {
    ...INITIAL_TAGGING_WORKSPACE_STATE,
    assets: [
      {
        assetId: SENSOR,
        assetType: 'sensor',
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
      },
    ],
  };
}

describe('R-49: one wearer per sensor recording — reducer', () => {
  it('takes one person and no bystanders', () => {
    let state = sensorState();
    state = taggingReducer(state, { type: 'ADD_PERSON_TAG', assetId: SENSOR, personId: PERSON_001 });
    state = taggingReducer(state, { type: 'ADD_PERSON_TAG', assetId: SENSOR, personId: PERSON_002 });
    expect(state.assets[0]?.personIds).toEqual([PERSON_001]);
    state = taggingReducer(state, { type: 'INCREMENT_BYSTANDER', assetId: SENSOR });
    state = taggingReducer(state, { type: 'SET_BYSTANDER_COUNT', assetId: SENSOR, count: 3 });
    expect(state.assets[0]?.bystanderCount).toBe(0);
    expect(getSensorRuleIssue(state.assets[0]!)).toBeNull();
  });

  it('lets existing extra tags be taken away, and a withdrawn wearer still becomes a bystander', () => {
    let state = sensorState({ personIds: [PERSON_001, PERSON_002], bystanderCount: 2 });
    expect(getSensorRuleIssue(state.assets[0]!)).toEqual({ extraPeople: 1, bystanders: 2 });
    state = taggingReducer(state, { type: 'DECREMENT_BYSTANDER', assetId: SENSOR });
    state = taggingReducer(state, { type: 'SET_BYSTANDER_COUNT', assetId: SENSOR, count: 0 });
    state = taggingReducer(state, { type: 'REMOVE_PERSON_TAG', assetId: SENSOR, personId: PERSON_002 });
    expect(getSensorRuleIssue(state.assets[0]!)).toBeNull();

    // R-05: a removed tag is never silently dropped, even on a sensor
    state = taggingReducer(state, {
      type: 'RESET_INELIGIBLE_TAGS',
      resets: [{ assetId: SENSOR, personIds: [PERSON_001] }],
    });
    expect(state.assets[0]).toMatchObject({ personIds: [], bystanderCount: 1 });
  });
});

describe('R-49: one wearer per sensor recording — People panel', () => {
  beforeEach(() => stubBrowserGlobals());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function openSensor(folder: MemoryFolder) {
    const user = userEvent.setup();
    window.showDirectoryPicker = vi.fn().mockResolvedValue(folder.handle);
    render(<App />);
    await user.click(screen.getByTestId('open-folder-button'));
    await user.upload(
      await screen.findByTestId('consented-list-input'),
      new File([SAMPLE_LIST_CSV], 'consented_list.sample.csv', { type: 'text/csv' })
    );
    await waitFor(() => expect(screen.getByTestId('proceed-button')).not.toBeDisabled());
    await user.click(screen.getByTestId('proceed-button'));
    await user.click(screen.getByTestId(`workspace-asset-item-${SENSOR}`));
    return user;
  }

  it('disables a second person and offers no bystander stepper', async () => {
    const user = await openSensor(new MemoryFolder('c', { [SENSOR]: SENSOR_CSV }));
    expect(screen.queryByTestId('bystander-increment-btn')).not.toBeInTheDocument();
    await user.click(screen.getByTestId(`select-person-btn-${PERSON_001}`));
    expect(screen.getByTestId(`select-person-btn-${PERSON_002}`)).toBeDisabled();
    await user.keyboard('b');
    expect(screen.queryByTestId('bystander-count-value')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sensor-rule-warning')).not.toBeInTheDocument();
  });

  it('warns about a resumed sensor with two people and a bystander', async () => {
    const folder = new MemoryFolder('c', {
      [SENSOR]: SENSOR_CSV,
      '.dct-progress.json': progressJson({
        collection_ref: 'c',
        assets: {
          [SENSOR]: {
            sha256: null,
            captured_at: '2026-11-04T06:02:11Z',
            captured_at_source: 'file_modified',
            asset_type: 'sensor',
            person_ids: [PERSON_001, PERSON_002],
            bystander_count: 1,
            no_person: false,
            reviewed_to_end: false,
            external_review_confirmed: false,
            state: 'active',
          },
        },
      }),
    });
    await openSensor(folder);
    expect(screen.getByTestId('sensor-rule-warning')).toHaveTextContent('2 people tagged');
    expect(screen.getByTestId('bystander-increment-btn')).toBeDisabled();
    expect(screen.getByTestId('bystander-decrement-btn')).not.toBeDisabled();
  });
});
