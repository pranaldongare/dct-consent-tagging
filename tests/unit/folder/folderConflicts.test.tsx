import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '@/app/App';
import {
  PROGRESS_FILE_NAME,
  createDebouncedProgressSaver,
  createFolderPresence,
  type PresenceChannel,
  type ProgressDocument,
} from '@/folder';
import {
  MemoryFolder,
  PROJECT_ID,
  SAMPLE_LIST_CSV,
  progressJson,
  stubBrowserGlobals,
} from '../helpers/dctTestKit';

/** BroadcastChannel stand-in: delivers to every other channel on the same bus. */
function makeBus() {
  const channels: PresenceChannel[] = [];
  return () => {
    const channel: PresenceChannel = {
      onmessage: null,
      postMessage(message: unknown) {
        for (const other of channels) {
          if (other !== channel) {
            setTimeout(() => other.onmessage?.({ data: message } as MessageEvent), 0);
          }
        }
      },
      close() {
        channels.splice(channels.indexOf(channel), 1);
      },
    };
    channels.push(channel);
    return channel;
  };
}

function fakeDir(name: string): FileSystemDirectoryHandle {
  const handle = {
    kind: 'directory',
    name,
    isSameEntry: async (other: FileSystemHandle) => other === (handle as unknown),
  };
  return handle as unknown as FileSystemDirectoryHandle;
}

describe('R-47: one tab per folder', () => {
  it('learns when another tab has the same folder open', async () => {
    const bus = makeBus();
    const folderX = fakeDir('x');
    const folderY = fakeDir('y');
    const otherTab = createFolderPresence(() => folderX, bus);
    const thisTab = createFolderPresence(() => null, bus);

    expect(await thisTab.isOpenElsewhere(folderX, 200)).toBe(true);
    expect(await thisTab.isOpenElsewhere(folderY, 50)).toBe(false);

    otherTab.close();
    expect(await thisTab.isOpenElsewhere(folderX, 50)).toBe(false);
    thisTab.close();
  });

  it('answers no when there is no channel or the handle cannot be sent', async () => {
    expect(await createFolderPresence(() => null, () => null).isOpenElsewhere(fakeDir('x'))).toBe(
      false
    );
    const throwing: PresenceChannel = {
      onmessage: null,
      postMessage() {
        throw new Error('DataCloneError');
      },
      close() {},
    };
    expect(
      await createFolderPresence(() => null, () => throwing).isOpenElsewhere(fakeDir('x'))
    ).toBe(false);
  });
});

describe('R-47: a progress file changed elsewhere stops auto-save', () => {
  const doc = (collectionRef: string): ProgressDocument => ({
    ...(JSON.parse(progressJson()) as ProgressDocument),
    collection_ref: collectionRef,
    project_id: PROJECT_ID,
  });

  it('refuses to overwrite, keeps refusing, and resumes after a new baseline', async () => {
    const folder = new MemoryFolder('c', { [PROGRESS_FILE_NAME]: progressJson() });
    const results: boolean[] = [];
    const saver = createDebouncedProgressSaver(10, (r) => results.push(r.written));
    await saver.captureBaseline(folder.handle);

    saver.schedule(folder.handle, doc('one'));
    expect((await saver.flush())?.written).toBe(true);
    saver.schedule(folder.handle, doc('two'));
    expect((await saver.flush())?.written).toBe(true);

    folder.externalWrite(PROGRESS_FILE_NAME, progressJson({ collection_ref: 'other-tab' }));
    saver.schedule(folder.handle, doc('three'));
    const conflict = await saver.flush();
    expect(conflict).toMatchObject({ written: false, conflict: true });
    expect(folder.text(PROGRESS_FILE_NAME)).toContain('other-tab');

    // Still stopped, even though nothing changed since
    saver.schedule(folder.handle, doc('four'));
    expect((await saver.flush())?.conflict).toBe(true);
    expect(folder.text(PROGRESS_FILE_NAME)).toContain('other-tab');

    await saver.captureBaseline(folder.handle);
    saver.schedule(folder.handle, doc('five'));
    expect((await saver.flush())?.written).toBe(true);
    expect(folder.text(PROGRESS_FILE_NAME)).toContain('five');
  });

  it('a missing progress file that appears is a conflict too', async () => {
    const folder = new MemoryFolder('c');
    const saver = createDebouncedProgressSaver(10);
    await saver.captureBaseline(folder.handle);
    folder.externalWrite(PROGRESS_FILE_NAME, progressJson());
    saver.schedule(folder.handle, doc('mine'));
    expect((await saver.flush())?.conflict).toBe(true);
  });
});

describe('R-47: workspace and Start screen', () => {
  beforeEach(() => stubBrowserGlobals());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shows the banner and stops saving when another window writes the progress file', async () => {
    const user = userEvent.setup();
    const folder = MemoryFolder.withSampleImages();
    window.showDirectoryPicker = vi.fn().mockResolvedValue(folder.handle);
    render(<App />);
    await user.click(screen.getByTestId('open-folder-button'));
    await user.upload(
      screen.getByTestId('consented-list-input'),
      new File([SAMPLE_LIST_CSV], 'consented_list.sample.csv', { type: 'text/csv' })
    );
    await waitFor(() => expect(screen.getByTestId('proceed-button')).not.toBeDisabled());
    await user.click(screen.getByTestId('proceed-button'));
    await user.click(screen.getByTestId('workspace-asset-item-IMG-0001.png'));
    await user.click(screen.getByTestId('no-person-toggle'));
    await waitFor(() => expect(folder.text(PROGRESS_FILE_NAME)).toContain('IMG-0001.png'), {
      timeout: 3000,
    });

    const foreign = progressJson({ collection_ref: 'written-by-another-window' });
    folder.externalWrite(PROGRESS_FILE_NAME, foreign);
    await user.click(screen.getByTestId('workspace-asset-item-IMG-0002.png'));
    await user.click(screen.getByTestId('no-person-toggle'));
    await waitFor(() => expect(screen.getByTestId('progress-conflict-banner')).toBeInTheDocument(), {
      timeout: 3000,
    });
    expect(folder.text(PROGRESS_FILE_NAME)).toBe(foreign);
  });

  it('warns when another tab has the folder open, until the agent continues here', async () => {
    const bus = makeBus();
    const folder = MemoryFolder.withSampleImages();
    // The other tab: same folder open
    const otherTab = createFolderPresence(() => folder.handle, bus);
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        constructor() {
          return bus() as unknown as object;
        }
      }
    );
    const user = userEvent.setup();
    window.showDirectoryPicker = vi.fn().mockResolvedValue(folder.handle);
    render(<App />);
    await user.click(screen.getByTestId('open-folder-button'));
    await user.upload(
      screen.getByTestId('consented-list-input'),
      new File([SAMPLE_LIST_CSV], 'consented_list.sample.csv', { type: 'text/csv' })
    );
    await waitFor(() => expect(screen.getByTestId('folder-open-elsewhere')).toBeInTheDocument());
    expect(screen.getByTestId('proceed-button')).toBeDisabled();
    await user.click(screen.getByTestId('folder-open-elsewhere-continue-btn'));
    await waitFor(() => expect(screen.getByTestId('proceed-button')).not.toBeDisabled());
    otherTab.close();
  });
});
