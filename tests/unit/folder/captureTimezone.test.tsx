import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '@/app/App';
import {
  PROGRESS_FILE_NAME,
  extractCaptureTime,
  isValidTimezone,
  listTimezones,
  parseProgressJson,
} from '@/folder';
import {
  MemoryFolder,
  SAMPLE_LIST_CSV,
  makeExifJpeg,
  progressJson,
  stubBrowserGlobals,
} from '../helpers/dctTestKit';

const PHOTO = 'IMG-0101.jpg';
const PHOTO_BYTES = makeExifJpeg('2026:11:04 11:32:11');

function rowFor(assetId: string) {
  return screen.getAllByRole('row').find((r) => r.textContent?.includes(assetId));
}

describe('R-48: capture time zone — helpers', () => {
  it('reads the synthetic EXIF time in the given zone', async () => {
    const file = new File([PHOTO_BYTES.slice().buffer as ArrayBuffer], PHOTO, { type: 'image/jpeg' });
    expect(await extractCaptureTime(file, 'image', 'Asia/Kolkata')).toEqual({
      capturedAt: '2026-11-04T06:02:11Z',
      source: 'exif',
    });
    expect((await extractCaptureTime(file, 'image', 'UTC')).capturedAt).toBe('2026-11-04T11:32:11Z');
  });

  it('validates zones and lists them', () => {
    expect(isValidTimezone('Asia/Kolkata')).toBe(true);
    expect(isValidTimezone('Mars/Olympus')).toBe(false);
    expect(listTimezones()).toContain('UTC');
    expect(listTimezones('Asia/Kolkata')).toContain('Asia/Kolkata');
  });
});

describe('R-48: capture time zone — Start screen', () => {
  beforeEach(() => stubBrowserGlobals());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function open(folder: MemoryFolder) {
    const user = userEvent.setup();
    window.showDirectoryPicker = vi.fn().mockResolvedValue(folder.handle);
    render(<App />);
    await user.click(screen.getByTestId('open-folder-button'));
    await waitFor(() => expect(rowFor(PHOTO)).toBeTruthy());
    return user;
  }

  it('re-reads photo times when the zone changes and saves the zone in progress', async () => {
    const folder = MemoryFolder.withSampleImages('sample-collection', { [PHOTO]: PHOTO_BYTES });
    const user = await open(folder);
    expect(screen.getByTestId('capture-timezone-select')).toHaveValue('Asia/Kolkata');
    await waitFor(() => expect(rowFor(PHOTO)).toHaveTextContent('2026-11-04T06:02:11Z'));

    await user.selectOptions(screen.getByTestId('capture-timezone-select'), 'UTC');
    await waitFor(() => expect(rowFor(PHOTO)).toHaveTextContent('2026-11-04T11:32:11Z'));

    await user.upload(
      screen.getByTestId('consented-list-input'),
      new File([SAMPLE_LIST_CSV], 'consented_list.sample.csv', { type: 'text/csv' })
    );
    await waitFor(() => expect(screen.getByTestId('proceed-button')).not.toBeDisabled());
    await user.click(screen.getByTestId('proceed-button'));
    await user.click(screen.getByTestId(`workspace-asset-item-${PHOTO}`));
    await user.click(screen.getByTestId('no-person-toggle'));
    await waitFor(
      () => {
        const doc = parseProgressJson(folder.text(PROGRESS_FILE_NAME) ?? '').document;
        expect(doc?.capture_timezone).toBe('UTC');
        expect(doc?.assets[PHOTO]?.captured_at).toBe('2026-11-04T11:32:11Z');
      },
      { timeout: 3000 }
    );
  });

  it('uses the zone saved in the progress file when the folder is opened', async () => {
    const folder = MemoryFolder.withSampleImages('sample-collection', {
      [PHOTO]: PHOTO_BYTES,
      [PROGRESS_FILE_NAME]: progressJson({ capture_timezone: 'Europe/London' }),
    });
    await open(folder);
    expect(screen.getByTestId('capture-timezone-select')).toHaveValue('Europe/London');
    // GMT in November
    await waitFor(() => expect(rowFor(PHOTO)).toHaveTextContent('2026-11-04T11:32:11Z'));
  });
});
