import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Papa from 'papaparse';
import App from '@/app/App';
import { PROGRESS_FILE_NAME, parseProgressJson } from '@/folder';
import { validateExportWithConsentedList } from '@/validation';
import { loadConsentedList, type ConsentedListResult } from '@/list';
import {
  MemoryFolder,
  PERSON_001,
  SAMPLE_LIST_CSV,
  stubBrowserGlobals,
} from '../helpers/dctTestKit';

const list = (() => {
  const result = loadConsentedList(SAMPLE_LIST_CSV);
  if (!result.success) throw new Error('sample list');
  return result.data as ConsentedListResult;
})();

function sheetRows(text: string) {
  return Papa.parse<Record<string, string>>(text, { header: true, skipEmptyLines: true }).data;
}

describe('R-52: batch sheets of the assets that are done', () => {
  beforeEach(() => stubBrowserGlobals());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('saves the done assets now and the rest in a later sheet', async () => {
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

    await user.click(screen.getByTestId('workspace-asset-item-IMG-0001.png'));
    await user.click(screen.getByTestId(`select-person-btn-${PERSON_001}`));
    await user.click(screen.getByTestId('workspace-asset-item-IMG-0002.png'));
    await user.click(screen.getByTestId('no-person-toggle'));
    await user.click(screen.getByTestId('go-to-review-btn'));

    await waitFor(() =>
      expect(screen.getByTestId('save-done-sheet-btn')).toHaveTextContent('(2)')
    );
    expect(screen.getByTestId('save-sheet-btn')).toBeDisabled();
    await user.click(screen.getByTestId('save-done-sheet-btn'));
    await waitFor(() => expect(screen.getByTestId('saved-file-name')).toBeInTheDocument());

    const first = folder.names().filter((n) => n.startsWith('asset_export_'));
    expect(first).toHaveLength(1);
    const firstText = folder.text(first[0]!)!;
    expect([...new Set(sheetRows(firstText).map((r) => r.asset_id))]).toEqual([
      'IMG-0001.png',
      'IMG-0002.png',
    ]);
    expect(validateExportWithConsentedList(list, firstText, new Date()).errors).toEqual([]);

    // Finish the rest, then save the whole collection
    await user.click(screen.getByTestId('review-back-to-workspace-btn'));
    for (const name of ['IMG-0003.png', 'IMG-0004.png']) {
      await user.click(screen.getByTestId(`workspace-asset-item-${name}`));
      await user.click(screen.getByTestId('no-person-toggle'));
    }
    await user.click(screen.getByTestId('go-to-review-btn'));
    await waitFor(() => expect(screen.getByTestId('save-sheet-btn')).not.toBeDisabled());
    expect(screen.queryByTestId('save-done-sheet-btn')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('save-sheet-btn'));
    await waitFor(() =>
      expect(folder.names().filter((n) => n.startsWith('asset_export_'))).toHaveLength(2)
    );

    const second = folder.names().filter((n) => n.startsWith('asset_export_') && n !== first[0]);
    const secondRows = sheetRows(folder.text(second[0]!)!);
    const firstRows = sheetRows(firstText);
    expect(new Set(secondRows.map((r) => r.asset_id)).size).toBe(4);
    expect(secondRows[0]?.collection_ref).toBe(firstRows[0]?.collection_ref);
    expect(secondRows[0]?.export_id).not.toBe(firstRows[0]?.export_id);

    await waitFor(() => {
      const progress = parseProgressJson(folder.text(PROGRESS_FILE_NAME)!).document!;
      expect(progress.saves.map((s) => s.file)).toEqual([first[0], second[0]]);
    });
  });
});
