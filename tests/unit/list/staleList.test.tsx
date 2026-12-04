import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '@/app/App';
import { checkListNotOlder, loadConsentedList } from '@/list';
import {
  MemoryFolder,
  PERSON_001,
  SAMPLE_LIST_CSV,
  SAMPLE_LIST_GENERATED_AT,
  editSampleList,
  progressJson,
  stubBrowserGlobals,
} from '../helpers/dctTestKit';

const OLDER_LIST_CSV = editSampleList((row) => ({
  ...row,
  list_generated_at: '2026-10-25T04:30:00Z',
}));
const NEWER_LIST_CSV = editSampleList((row) => ({
  ...row,
  list_generated_at: '2026-11-03T04:30:00Z',
}));

describe('R-43: an older consented list is refused — parser', () => {
  it('compares list_generated_at with the newest one already used', () => {
    expect(checkListNotOlder('2026-11-01T04:30:00Z', '2026-11-01T04:30:00Z')).toBeNull();
    expect(checkListNotOlder('2026-11-02T00:00:00Z', '2026-11-01T04:30:00Z')).toBeNull();
    expect(checkListNotOlder('2026-11-01T04:30:00Z', undefined)).toBeNull();
    expect(checkListNotOlder('2026-10-25T04:30:00Z', '2026-11-01T04:30:00Z')?.code).toBe('STALE_LIST');
  });

  it('refuses the whole list, and the message carries no names', () => {
    const result = loadConsentedList(OLDER_LIST_CSV, { minimumGeneratedAt: SAMPLE_LIST_GENERATED_AT });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.code).toBe('STALE_LIST');
    expect(result.errors[0]?.message).not.toMatch(/Synthetic Person/);

    expect(
      loadConsentedList(SAMPLE_LIST_CSV, { minimumGeneratedAt: SAMPLE_LIST_GENERATED_AT }).success
    ).toBe(true);
  });
});

describe('R-43: an older consented list is refused — Start screen', () => {
  beforeEach(() => stubBrowserGlobals());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function openFolder(user: ReturnType<typeof userEvent.setup>, folder: MemoryFolder) {
    window.showDirectoryPicker = vi.fn().mockResolvedValue(folder.handle);
    render(<App />);
    await user.click(screen.getByTestId('open-folder-button'));
    await waitFor(() => expect(screen.getByTestId('folder-name')).toHaveTextContent(folder.name));
  }

  async function uploadList(user: ReturnType<typeof userEvent.setup>, csv: string, name: string) {
    await user.upload(await screen.findByTestId('consented-list-input'), new File([csv], name, { type: 'text/csv' }));
  }

  it('refuses a list older than the one recorded in the progress file', async () => {
    const user = userEvent.setup();
    const folder = MemoryFolder.withSampleImages('sample-collection', {
      '.dct-progress.json': progressJson({ list_generated_at: '2026-11-03T04:30:00Z' }),
    });
    await openFolder(user, folder);

    await uploadList(user, SAMPLE_LIST_CSV, 'consented_list.sample.csv');
    await waitFor(() => expect(screen.getByTestId('list-error-banner')).toBeInTheDocument());
    expect(screen.getByTestId('list-error-message')).toHaveTextContent('STALE_LIST');
    expect(screen.getByTestId('proceed-button')).toBeDisabled();

    await uploadList(user, NEWER_LIST_CSV, 'consented_list.newer.csv');
    await waitFor(() => expect(screen.queryByTestId('list-error-banner')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('proceed-button')).not.toBeDisabled());
  });

  it('refuses an older list than the one loaded earlier in the session and keeps the newer one', async () => {
    const user = userEvent.setup();
    const folder = MemoryFolder.withSampleImages();
    await openFolder(user, folder);

    await uploadList(user, SAMPLE_LIST_CSV, 'consented_list.sample.csv');
    await waitFor(() => expect(screen.getByTestId('proceed-button')).not.toBeDisabled());
    await user.click(screen.getByTestId('proceed-button'));
    await user.click(screen.getByTestId('workspace-asset-item-IMG-0001.png'));
    await user.click(screen.getByTestId(`select-person-btn-${PERSON_001}`));
    await user.click(screen.getByTestId('back-to-start-btn'));

    await uploadList(user, OLDER_LIST_CSV, 'consented_list.older.csv');
    await waitFor(() =>
      expect(screen.getByTestId('list-error-message')).toHaveTextContent('STALE_LIST')
    );
    // The newer list stays loaded, so tagging can go on with it.
    expect(screen.getByTestId('proceed-button')).not.toBeDisabled();
    await user.click(screen.getByTestId('proceed-button'));
    await user.click(screen.getByTestId('workspace-asset-item-IMG-0001.png'));
    expect(screen.getByTestId(`selected-person-chip-${PERSON_001}`)).toHaveTextContent(
      'Synthetic Person 001'
    );
  });

  it('refuses a list already loaded when the folder opened afterwards was tagged with a newer one', async () => {
    const user = userEvent.setup();
    const folder = MemoryFolder.withSampleImages('sample-collection', {
      '.dct-progress.json': progressJson({ list_generated_at: '2026-11-03T04:30:00Z' }),
    });
    window.showDirectoryPicker = vi.fn().mockResolvedValue(folder.handle);
    render(<App />);
    await uploadList(user, SAMPLE_LIST_CSV, 'consented_list.sample.csv');
    await user.click(screen.getByTestId('open-folder-button'));
    await waitFor(() =>
      expect(screen.getByTestId('list-error-message')).toHaveTextContent('STALE_LIST')
    );
    expect(screen.getByTestId('proceed-button')).toBeDisabled();
  });
});
