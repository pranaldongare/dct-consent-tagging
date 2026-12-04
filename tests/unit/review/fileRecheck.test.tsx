import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '@/app/App';
import { hashBlobSha256, recheckAssetFiles } from '@/review';
import type { AssetTagState } from '@/tagging';
import {
  MemoryFolder,
  SAMPLE_LIST_CSV,
  readSampleBytes,
  stubBrowserGlobals,
} from '../helpers/dctTestKit';

const IMAGES = ['IMG-0001.png', 'IMG-0002.png', 'IMG-0003.png', 'IMG-0004.png'];

describe('R-46: re-check files before saving — logic', () => {
  beforeEach(() => stubBrowserGlobals());
  afterEach(() => vi.unstubAllGlobals());

  async function snapshot(folder: MemoryFolder) {
    const map = new Map<string, { file: File; handle: FileSystemFileHandle }>();
    const assets: AssetTagState[] = [];
    for (const name of IMAGES) {
      const handle = await folder.handle.getFileHandle(name);
      const file = await handle.getFile();
      map.set(name, { file, handle });
      assets.push({
        assetId: name,
        assetType: 'image',
        capturedAt: '2026-11-04T06:02:11Z',
        captureTimeSource: 'last_modified',
        sizeBytes: file.size,
        sha256: await hashBlobSha256(file),
        personIds: [],
        bystanderCount: 0,
        noPerson: true,
        reviewedToEnd: false,
        externalReviewConfirmed: false,
        state: 'active',
      });
    }
    return { map, assets };
  }

  it('passes untouched and merely touched files, and flags changed and missing ones', async () => {
    const folder = MemoryFolder.withSampleImages();
    const { map, assets } = await snapshot(folder);
    const hasher = vi.fn(hashBlobSha256);

    expect((await recheckAssetFiles(assets, map, hasher)).problems).toEqual([]);
    expect(hasher).not.toHaveBeenCalled();

    // Same bytes, newer time: hashed again, passes
    folder.externalWrite('IMG-0001.png', readSampleBytes('IMG-0001.png'));
    // Different bytes
    folder.externalWrite('IMG-0002.png', readSampleBytes('IMG-0003.png'));
    // Gone
    folder.files.delete('IMG-0004.png');

    const result = await recheckAssetFiles(assets, map, hasher);
    expect(result.rehashedCount).toBe(2);
    expect(result.problems.map((p) => [p.assetId, p.kind])).toEqual([
      ['IMG-0002.png', 'changed'],
      ['IMG-0004.png', 'missing'],
    ]);
    const changed = result.problems[0];
    expect(changed?.kind === 'changed' && changed.sha256).toBe(assets[2]?.sha256);
  });
});

describe('R-46: re-check files before saving — Review screen', () => {
  beforeEach(() => stubBrowserGlobals());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function tagAllAndReview(folder: MemoryFolder) {
    const user = userEvent.setup();
    window.showDirectoryPicker = vi.fn().mockResolvedValue(folder.handle);
    render(<App />);
    await user.click(screen.getByTestId('open-folder-button'));
    await waitFor(() => expect(screen.getByTestId('folder-name')).toHaveTextContent(folder.name));
    await user.upload(
      screen.getByTestId('consented-list-input'),
      new File([SAMPLE_LIST_CSV], 'consented_list.sample.csv', { type: 'text/csv' })
    );
    await waitFor(() => expect(screen.getByTestId('proceed-button')).not.toBeDisabled());
    await user.click(screen.getByTestId('proceed-button'));
    for (const name of IMAGES) {
      await user.click(screen.getByTestId(`workspace-asset-item-${name}`));
      await user.click(screen.getByTestId('no-person-toggle'));
    }
    await user.click(screen.getByTestId('go-to-review-btn'));
    await waitFor(() => expect(screen.getByTestId('save-sheet-btn')).not.toBeDisabled());
    return user;
  }

  it('blocks the save and flags a file changed after it was tagged', async () => {
    const folder = MemoryFolder.withSampleImages();
    const user = await tagAllAndReview(folder);

    folder.externalWrite('IMG-0003.png', readSampleBytes('IMG-0001.png'));
    await user.click(screen.getByTestId('save-sheet-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('save-sheet-error')).toHaveTextContent('IMG-0003.png')
    );
    expect(folder.names().some((n) => n.startsWith('asset_export_'))).toBe(false);
    expect(screen.getByTestId('save-sheet-btn')).toBeDisabled();

    await user.click(screen.getByTestId('review-back-to-workspace-btn'));
    const item = screen.getByTestId('workspace-asset-item-IMG-0003.png');
    expect(within(item).getByText(/changed — check tags/)).toBeInTheDocument();

    // After checking the tags, the sheet saves with the new hash
    await user.click(item);
    await user.click(screen.getByTestId('confirm-changed-tags-btn'));
    await user.click(screen.getByTestId('go-to-review-btn'));
    await waitFor(() => expect(screen.getByTestId('save-sheet-btn')).not.toBeDisabled());
    await user.click(screen.getByTestId('save-sheet-btn'));
    await waitFor(() => expect(screen.getByTestId('saved-file-name')).toBeInTheDocument());
    const sheetName = folder.names().find((n) => n.startsWith('asset_export_'))!;
    const img1Sha = await hashBlobSha256(new Blob([readSampleBytes('IMG-0001.png').slice().buffer as ArrayBuffer]));
    const img3Line = folder.text(sheetName)!.split('\n').find((l) => l.includes('IMG-0003.png'))!;
    expect(img3Line).toContain(img1Sha);
  });

  it('saves when a file was only touched', async () => {
    const folder = MemoryFolder.withSampleImages();
    const user = await tagAllAndReview(folder);
    folder.externalWrite('IMG-0002.png', readSampleBytes('IMG-0002.png'));
    await user.click(screen.getByTestId('save-sheet-btn'));
    await waitFor(() => expect(screen.getByTestId('saved-file-name')).toBeInTheDocument());
  });

  it('blocks the save and flags a file removed after it was tagged', async () => {
    const folder = MemoryFolder.withSampleImages();
    const user = await tagAllAndReview(folder);
    folder.files.delete('IMG-0004.png');
    await user.click(screen.getByTestId('save-sheet-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('save-sheet-error')).toHaveTextContent('1 missing')
    );
    await user.click(screen.getByTestId('review-back-to-workspace-btn'));
    expect(
      within(screen.getByTestId('workspace-asset-item-IMG-0004.png')).getByText(/missing/)
    ).toBeInTheDocument();
  });
});
