import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '@/app/App';
import {
  PROGRESS_BACKUP_FILE_NAME,
  PROGRESS_FILE_NAME,
  backupCurrentProgress,
  damagedProgressFileName,
  moveAsideDamagedProgress,
  parseProgressJson,
  readSavedSheets,
  rebuildProgressFromSheets,
} from '@/folder';
import {
  EXAMPLES_DIR,
  MemoryFolder,
  PERSON_001,
  PERSON_002,
  PROJECT_ID,
  SAMPLE_LIST_CSV,
  progressJson,
  stubBrowserGlobals,
} from '../helpers/dctTestKit';

const SHEET = fs.readFileSync(path.join(EXAMPLES_DIR, 'asset_export.sample.csv'), 'utf8');
const CORRECTION = fs.readFileSync(
  path.join(EXAMPLES_DIR, 'asset_export.correction.sample.csv'),
  'utf8'
);
const SHEET_NAME = 'asset_export_20261104T100000Z.csv';
const CORRECTION_NAME = 'asset_export_20261105T090000Z.csv';

describe('R-44: progress backup and damaged-file protection', () => {
  it('backs up only a valid progress file', async () => {
    const folder = new MemoryFolder('c', { [PROGRESS_FILE_NAME]: progressJson() });
    expect(await backupCurrentProgress(folder.handle)).toBe(true);
    expect(folder.text(PROGRESS_BACKUP_FILE_NAME)).toBe(progressJson());

    folder.externalWrite(PROGRESS_FILE_NAME, '{"format": "dct.prog');
    expect(await backupCurrentProgress(folder.handle)).toBe(false);
    // The good backup is not replaced by the damaged file
    expect(folder.text(PROGRESS_BACKUP_FILE_NAME)).toBe(progressJson());
  });

  it('moves a damaged file aside under a timestamped name', async () => {
    const folder = new MemoryFolder('c', { [PROGRESS_FILE_NAME]: '{broken' });
    const now = new Date('2026-11-05T12:34:56.789Z');
    expect(damagedProgressFileName(now)).toBe('.dct-progress.damaged-20261105T123456Z.json');
    expect(await moveAsideDamagedProgress(folder.handle, now)).toBe(
      '.dct-progress.damaged-20261105T123456Z.json'
    );
    expect(folder.text(PROGRESS_FILE_NAME)).toBeUndefined();
    expect(folder.text('.dct-progress.damaged-20261105T123456Z.json')).toBe('{broken');
  });
});

describe('R-45: rebuild progress from saved sheets', () => {
  it('applies sheets oldest first, a later sheet replacing an asset', () => {
    const result = rebuildProgressFromSheets([
      { fileName: CORRECTION_NAME, text: CORRECTION },
      { fileName: SHEET_NAME, text: SHEET },
    ]);
    expect(result.usedSheets).toEqual([SHEET_NAME, CORRECTION_NAME]);
    expect(result.skippedSheets).toEqual([]);
    const doc = result.document!;
    expect(doc.project_id).toBe(PROJECT_ID);
    expect(doc.collection_ref).toBe('LAB-A-2026-11-04-01');
    expect(doc.assets['IMG-0001.png']?.person_ids).toEqual([PERSON_001, PERSON_002]);
    // The correction replaced IMG-0002 (one person, no bystander, new hash)
    expect(doc.assets['IMG-0002.png']?.person_ids).toEqual([PERSON_001]);
    expect(doc.assets['IMG-0002.png']?.bystander_count).toBe(0);
    expect(doc.assets['IMG-0002.png']?.sha256).toBe(
      '0caf0360e7391643e7fd419ae9f7bb489fab57e0ac0932342d91acab5a0a2896'
    );
    expect(doc.saves.map((s) => s.file)).toEqual([SHEET_NAME, CORRECTION_NAME]);
    expect(doc.saves[0]?.held).toContain('IMG-0002.png');
    // The rebuilt document is itself a valid progress document
    expect(parseProgressJson(JSON.stringify(doc)).document).not.toBeNull();
  });

  it('skips sheets it cannot read and reports why', () => {
    const result = rebuildProgressFromSheets([
      { fileName: 'asset_export_bad.csv', text: 'a,b\n1,2\n' },
    ]);
    expect(result.document).toBeNull();
    expect(result.skippedSheets[0]?.reason).toMatch(/missing columns/);
  });

  it('reads only top-level asset_export_*.csv files', async () => {
    const folder = new MemoryFolder('c', {
      [SHEET_NAME]: SHEET,
      'notes.csv': 'x',
      'consented_list.csv': SAMPLE_LIST_CSV,
    });
    expect((await readSavedSheets(folder.handle)).map((s) => s.fileName)).toEqual([SHEET_NAME]);
  });
});

describe('R-44/R-45: recovery on the Start screen', () => {
  beforeEach(() => stubBrowserGlobals());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function openFolder(folder: MemoryFolder) {
    const user = userEvent.setup();
    window.showDirectoryPicker = vi.fn().mockResolvedValue(folder.handle);
    render(<App />);
    await user.click(screen.getByTestId('open-folder-button'));
    await waitFor(() => expect(screen.getByTestId('folder-name')).toHaveTextContent(folder.name));
    await user.upload(
      screen.getByTestId('consented-list-input'),
      new File([SAMPLE_LIST_CSV], 'consented_list.sample.csv', { type: 'text/csv' })
    );
    return user;
  }

  it('pauses on a damaged file and restores the backup, keeping the damaged file', async () => {
    const backup = progressJson({
      assets: {
        'IMG-0001.png': {
          sha256: null,
          captured_at: '2026-11-04T06:02:11Z',
          captured_at_source: 'file_modified',
          asset_type: 'image',
          person_ids: [PERSON_001],
          bystander_count: 0,
          no_person: false,
          reviewed_to_end: true,
          external_review_confirmed: false,
          state: 'active',
        },
      },
    });
    const folder = MemoryFolder.withSampleImages('sample-collection', {
      [PROGRESS_FILE_NAME]: '{"format": "dct.prog',
      [PROGRESS_BACKUP_FILE_NAME]: backup,
    });
    const user = await openFolder(folder);
    await waitFor(() =>
      expect(screen.getByTestId('progress-recovery-panel')).toHaveAttribute('data-kind', 'damaged')
    );
    expect(screen.getByTestId('proceed-button')).toBeDisabled();

    await user.click(screen.getByTestId('progress-recovery-backup-btn'));
    await waitFor(() =>
      expect(screen.queryByTestId('progress-recovery-panel')).not.toBeInTheDocument()
    );
    expect(folder.names().some((n) => n.startsWith('.dct-progress.damaged-'))).toBe(true);
    await waitFor(() => expect(screen.getByTestId('resume-banner')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('proceed-button')).not.toBeDisabled());
    await user.click(screen.getByTestId('proceed-button'));
    await user.click(screen.getByTestId('workspace-asset-item-IMG-0001.png'));
    expect(screen.getByTestId(`selected-person-chip-${PERSON_001}`)).toBeInTheDocument();
  });

  it('offers to rebuild from sheets when the progress file is missing', async () => {
    const folder = MemoryFolder.withSampleImages('sample-collection', { [SHEET_NAME]: SHEET });
    const user = await openFolder(folder);
    await waitFor(() =>
      expect(screen.getByTestId('progress-recovery-panel')).toHaveAttribute('data-kind', 'missing')
    );
    // A missing progress file does not block tagging
    await waitFor(() => expect(screen.getByTestId('proceed-button')).not.toBeDisabled());
    await user.click(screen.getByTestId('progress-recovery-sheets-btn'));
    await waitFor(() => expect(screen.getByTestId('resume-banner')).toBeInTheDocument());
    await user.click(screen.getByTestId('proceed-button'));
    await user.click(screen.getByTestId('workspace-asset-item-IMG-0001.png'));
    expect(screen.getByTestId(`selected-person-chip-${PERSON_002}`)).toBeInTheDocument();
  });
});
