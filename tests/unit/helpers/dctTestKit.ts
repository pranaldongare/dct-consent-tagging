/**
 * Shared fixtures for app-level tests: a writable in-memory collection folder, a hashing worker
 * stand-in, and the synthetic sample collection and list. Synthetic data only (AGENTS.md rule 10).
 */
import fs from 'node:fs';
import path from 'node:path';
import { vi } from 'vitest';
import type { WorkerInboundMessage, WorkerOutboundMessage } from '@/folder';
import { computeSha256 } from '@/folder/sha256';

export const EXAMPLES_DIR = path.resolve(__dirname, '../../../docs/consent-tagging/examples');
export const SAMPLE_LIST_CSV = fs.readFileSync(
  path.join(EXAMPLES_DIR, 'consented_list.sample.csv'),
  'utf8'
);

// Synthetic ids from consented_list.sample.csv
export const PROJECT_ID = '6f1c2a8e-4b7d-4c1a-9e2f-3a5b7c9d1e01';
export const PERSON_001 = '3f1c9d2a-1b2c-4d3e-8f4a-5b6c7d8e9fa1';
export const PERSON_002 = '7a44b1c2-d3e4-4f50-9a6b-7c8d9e0f1ab2';
export const PERSON_003 = 'c2d3e4f5-a6b7-4c8d-9e0f-1a2b3c4d5e03';
export const PERSON_004 = 'd4e5f6a7-b8c9-4d0e-8f1a-2b3c4d5e6f04';
export const SAMPLE_LIST_GENERATED_AT = '2026-11-01T04:30:00Z';

/** The sample list with every row's fields rewritten by `edit` (header kept). */
export function editSampleList(edit: (row: Record<string, string>) => Record<string, string> | null): string {
  const [header, ...lines] = SAMPLE_LIST_CSV.trim().split('\n');
  const cols = (header ?? '').split(',');
  const out = [header];
  for (const line of lines) {
    const values = line.split(',');
    const row = Object.fromEntries(cols.map((c, i) => [c, values[i] ?? '']));
    const next = edit(row);
    if (next) out.push(cols.map((c) => next[c] ?? '').join(','));
  }
  return `${out.join('\n')}\n`;
}

export function readSampleBytes(name: string): Uint8Array {
  const buf = fs.readFileSync(path.join(EXAMPLES_DIR, 'sample-collection', name));
  return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

export const CAPTURE_MS = Date.UTC(2026, 10, 4, 6, 2, 11);

export class MockHashWorker {
  onmessage: ((e: MessageEvent<WorkerOutboundMessage>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  postMessage(data: WorkerInboundMessage) {
    if (data.type !== 'HASH_FILE') return;
    setTimeout(async () => {
      const ab = await data.file.arrayBuffer();
      this.onmessage?.({
        data: {
          type: 'DONE',
          jobId: data.jobId,
          assetId: data.assetId,
          sha256: computeSha256(new Uint8Array(ab)),
          totalBytes: data.file.size,
          durationMs: 1,
        },
      } as MessageEvent<WorkerOutboundMessage>);
    }, 2);
  }
  terminate() {}
}

/** jsdom's Blob can lack arrayBuffer(); the app reads uploaded lists with it. */
function ensureBlobArrayBuffer() {
  if (typeof Blob.prototype.arrayBuffer === 'function') return;
  Object.defineProperty(Blob.prototype, 'arrayBuffer', {
    configurable: true,
    value(this: Blob): Promise<ArrayBuffer> {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(this);
      });
    },
  });
}

export function stubBrowserGlobals(now = '2026-11-05T12:00:00Z') {
  ensureBlobArrayBuffer();
  vi.setSystemTime(new Date(now));
  vi.stubGlobal('Worker', MockHashWorker);
  // A real URL constructor (the hash worker is created with `new URL(...)`) with mocked blob URLs
  const RealURL = globalThis.URL;
  class MockURL extends RealURL {
    static createObjectURL = vi.fn(() => 'blob:mock-object-url');
    static revokeObjectURL = vi.fn();
  }
  vi.stubGlobal('URL', MockURL);
}

interface StoredFile {
  bytes: Uint8Array;
  lastModified: number;
}

/**
 * A flat, writable in-memory folder implementing the parts of FileSystemDirectoryHandle the app
 * uses: listing, reading, creating, writing (createWritable), renaming (move) and removing.
 */
export class MemoryFolder {
  readonly files = new Map<string, StoredFile>();
  private clock = Date.UTC(2026, 10, 5, 12, 0, 0);
  readonly handle: FileSystemDirectoryHandle;

  constructor(
    readonly name: string,
    initial: Record<string, string | Uint8Array> = {},
    lastModified = CAPTURE_MS
  ) {
    for (const [fileName, content] of Object.entries(initial)) {
      this.files.set(fileName, { bytes: toBytes(content), lastModified });
    }
    this.handle = this.makeDirectoryHandle();
  }

  static withSampleImages(name = 'sample-collection', extra: Record<string, string | Uint8Array> = {}) {
    const initial: Record<string, string | Uint8Array> = {};
    for (const f of ['IMG-0001.png', 'IMG-0002.png', 'IMG-0003.png', 'IMG-0004.png']) {
      initial[f] = readSampleBytes(f);
    }
    return new MemoryFolder(name, { ...initial, ...extra });
  }

  text(fileName: string): string | undefined {
    const f = this.files.get(fileName);
    return f ? new TextDecoder().decode(f.bytes) : undefined;
  }

  /** Replaces a file's bytes as another program would, with a newer modified time. */
  externalWrite(fileName: string, content: string | Uint8Array) {
    this.clock += 60_000;
    this.files.set(fileName, { bytes: toBytes(content), lastModified: this.clock });
  }

  names(): string[] {
    return [...this.files.keys()].sort();
  }

  private makeFileHandle(fileName: string): FileSystemFileHandle {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const folder = this;
    let currentName = fileName;
    return {
      kind: 'file',
      get name() {
        return currentName;
      },
      async getFile() {
        const stored = folder.files.get(currentName);
        if (!stored) {
          const err = new Error(`NotFoundError: ${currentName} not found`);
          err.name = 'NotFoundError';
          throw err;
        }
        return new File([stored.bytes.slice().buffer as ArrayBuffer], currentName, {
          lastModified: stored.lastModified,
        });
      },
      async createWritable() {
        const chunks: Uint8Array[] = [];
        return {
          async write(data: string | Uint8Array | Blob | ArrayBuffer) {
            if (typeof data === 'string') chunks.push(new TextEncoder().encode(data));
            else if (data instanceof Uint8Array) chunks.push(data);
            else if (data instanceof ArrayBuffer) chunks.push(new Uint8Array(data));
            else chunks.push(new Uint8Array(await (data as Blob).arrayBuffer()));
          },
          async close() {
            const total = chunks.reduce((n, c) => n + c.length, 0);
            const bytes = new Uint8Array(total);
            let offset = 0;
            for (const c of chunks) {
              bytes.set(c, offset);
              offset += c.length;
            }
            folder.clock += 1000;
            folder.files.set(currentName, { bytes, lastModified: folder.clock });
          },
          async abort() {},
        };
      },
      async move(newName: string) {
        const stored = folder.files.get(currentName);
        if (stored) {
          folder.files.delete(currentName);
          folder.files.set(newName, stored);
        }
        currentName = newName;
      },
      async isSameEntry(other: FileSystemHandle) {
        return other.kind === 'file' && other.name === currentName;
      },
    } as unknown as FileSystemFileHandle;
  }

  private makeDirectoryHandle(): FileSystemDirectoryHandle {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const folder = this;
    const handle = {
      kind: 'directory',
      name: folder.name,
      async *entries() {
        for (const fileName of [...folder.files.keys()]) {
          yield [fileName, folder.makeFileHandle(fileName)];
        }
      },
      async *values() {
        for (const fileName of [...folder.files.keys()]) {
          yield folder.makeFileHandle(fileName);
        }
      },
      async *keys() {
        for (const fileName of [...folder.files.keys()]) yield fileName;
      },
      async getFileHandle(fileName: string, opts?: { create?: boolean }) {
        if (!folder.files.has(fileName)) {
          if (!opts?.create) {
            const err = new Error(`NotFoundError: ${fileName} not found`);
            err.name = 'NotFoundError';
            throw err;
          }
          folder.files.set(fileName, { bytes: new Uint8Array(), lastModified: folder.clock });
        }
        return folder.makeFileHandle(fileName);
      },
      async getDirectoryHandle(dirName: string) {
        const err = new Error(`NotFoundError: directory ${dirName} not found`);
        err.name = 'NotFoundError';
        throw err;
      },
      async removeEntry(fileName: string) {
        if (!folder.files.delete(fileName)) {
          const err = new Error(`NotFoundError: ${fileName} not found`);
          err.name = 'NotFoundError';
          throw err;
        }
      },
      async isSameEntry(other: FileSystemHandle) {
        return (other as unknown) === handle;
      },
      async queryPermission() {
        return 'granted';
      },
      async requestPermission() {
        return 'granted';
      },
    };
    return handle as unknown as FileSystemDirectoryHandle;
  }
}

function toBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === 'string' ? new TextEncoder().encode(content) : content;
}

/** A minimal valid progress document for the sample project. */
export function progressJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      format: 'dct.progress',
      format_version: 1,
      collection_ref: 'sample-collection',
      project_id: PROJECT_ID,
      list_generated_at: SAMPLE_LIST_GENERATED_AT,
      assets: {},
      saves: [],
      ...overrides,
    },
    null,
    2
  );
}

/** A minimal JPEG holding only an EXIF DateTimeOriginal ("YYYY:MM:DD HH:MM:SS"), synthetic. */
export function makeExifJpeg(dateTimeOriginal: string): Uint8Array {
  const tiff = new Uint8Array(64);
  const view = new DataView(tiff.buffer);
  tiff.set([0x49, 0x49, 0x2a, 0x00]); // "II", 42
  view.setUint32(4, 8, true); // IFD0
  view.setUint16(8, 1, true);
  view.setUint16(10, 0x8769, true); // Exif IFD pointer
  view.setUint16(12, 4, true);
  view.setUint32(14, 1, true);
  view.setUint32(18, 26, true);
  view.setUint32(22, 0, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 0x9003, true); // DateTimeOriginal
  view.setUint16(30, 2, true);
  view.setUint32(32, 20, true);
  view.setUint32(36, 44, true);
  view.setUint32(40, 0, true);
  tiff.set(new TextEncoder().encode(dateTimeOriginal.padEnd(19).slice(0, 19)), 44);
  const header = new TextEncoder().encode('Exif\0\0');
  const segmentLength = 2 + header.length + tiff.length;
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xe1, segmentLength >> 8, segmentLength & 0xff,
    ...header, ...tiff, 0xff, 0xd9,
  ]);
}
