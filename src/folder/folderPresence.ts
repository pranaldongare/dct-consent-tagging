/**
 * R-47: one DCT tab per collection folder.
 *
 * Tabs of the app share a BroadcastChannel. A tab opening a folder posts the folder's handle;
 * every other tab compares it with its own open folder (`isSameEntry`) and answers if it is the
 * same. Only a directory handle is sent, never personal data, and nothing leaves the browser.
 */
export const FOLDER_PRESENCE_CHANNEL = 'dct-open-folders';
const DEFAULT_WAIT_MS = 300;

type PresenceMessage =
  | { type: 'query'; requestId: string; handle: FileSystemDirectoryHandle }
  | { type: 'in-use'; requestId: string };

export interface PresenceChannel {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
  close(): void;
}

export interface FolderPresence {
  /** True when another tab answers that it has this folder open. */
  isOpenElsewhere(handle: FileSystemDirectoryHandle, waitMs?: number): Promise<boolean>;
  close(): void;
}

function newRequestId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random()}`;
}

export function createFolderPresence(
  getOpenFolder: () => FileSystemDirectoryHandle | null,
  channelFactory: () => PresenceChannel | null = () =>
    typeof BroadcastChannel === 'undefined'
      ? null
      : (new BroadcastChannel(FOLDER_PRESENCE_CHANNEL) as unknown as PresenceChannel)
): FolderPresence {
  let channel: PresenceChannel | null = null;
  try {
    channel = channelFactory();
  } catch {
    channel = null;
  }
  const waiting = new Map<string, () => void>();

  if (channel) {
    const ch = channel;
    ch.onmessage = (event: MessageEvent) => {
      const message = event.data as PresenceMessage | undefined;
      if (!message || typeof message !== 'object') return;
      if (message.type === 'in-use') {
        waiting.get(message.requestId)?.();
        return;
      }
      if (message.type !== 'query') return;
      const open = getOpenFolder();
      if (!open || typeof open.isSameEntry !== 'function') return;
      void open
        .isSameEntry(message.handle)
        .then((same) => {
          if (same) ch.postMessage({ type: 'in-use', requestId: message.requestId });
        })
        .catch(() => undefined);
    };
  }

  return {
    isOpenElsewhere(handle, waitMs = DEFAULT_WAIT_MS) {
      if (!channel) return Promise.resolve(false);
      const requestId = newRequestId();
      try {
        channel.postMessage({ type: 'query', requestId, handle });
      } catch {
        // A handle that cannot be cloned (tests, unusual browsers): nothing to compare
        return Promise.resolve(false);
      }
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          waiting.delete(requestId);
          resolve(false);
        }, waitMs);
        waiting.set(requestId, () => {
          clearTimeout(timer);
          waiting.delete(requestId);
          resolve(true);
        });
      });
    },
    close() {
      waiting.clear();
      channel?.close();
      channel = null;
    },
  };
}
