import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Synthetic ids from docs/consent-tagging/examples/consented_list.sample.csv
const PERSON_001 = '3f1c9d2a-1b2c-4d3e-8f4a-5b6c7d8e9fa1';
const PERSON_002 = '7a44b1c2-d3e4-4f50-9a6b-7c8d9e0f1ab2';

const EXAMPLES = path.resolve(__dirname, '../docs/consent-tagging/examples');
const sampleListCsv = fs.readFileSync(path.join(EXAMPLES, 'consented_list.sample.csv'), 'utf8');
// The same project's list re-issued after Synthetic Person 001 withdrew consent.
const freshListCsv = sampleListCsv
  .split('\n')
  .filter((line) => !line.includes(PERSON_001))
  .join('\n');

declare global {
  interface Window {
    __dctWrittenFiles?: Record<string, string>;
  }
}

interface Fixture {
  name: string;
  base64: string;
  lastModified: number;
}

/** A writable in-page folder holding the four sample images (no media to play through). */
async function installImageFolder(page: Page) {
  const fixtures: Fixture[] = ['IMG-0001.png', 'IMG-0002.png', 'IMG-0003.png', 'IMG-0004.png'].map(
    (name) => ({
      name,
      base64: fs.readFileSync(path.join(EXAMPLES, 'sample-collection', name)).toString('base64'),
      lastModified: Date.UTC(2026, 10, 4, 6, 2, 11),
    })
  );

  await page.addInitScript((files: Fixture[]) => {
    const toFile = (f: Fixture) => {
      const bin = atob(f.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new File([bytes.buffer as ArrayBuffer], f.name, { lastModified: f.lastModified });
    };
    const written: Record<string, string> = {};
    window.__dctWrittenFiles = written;

    const writableHandle = (initialName: string) => {
      let name = initialName;
      let pending = written[name] ?? '';
      return {
        kind: 'file' as const,
        get name() {
          return name;
        },
        async getFile() {
          return new File([written[name] ?? ''], name);
        },
        async createWritable() {
          return {
            async write(data: string) {
              pending = typeof data === 'string' ? data : String(data);
            },
            async close() {
              written[name] = pending;
            },
          };
        },
        async move(newName: string) {
          const content = written[name] ?? pending;
          delete written[name];
          name = newName;
          written[newName] = content;
        },
      };
    };

    const dir = {
      kind: 'directory',
      name: 'sample-collection',
      async *entries() {
        for (const f of files) {
          const file = toFile(f);
          yield [f.name, { kind: 'file', name: f.name, getFile: async () => file }];
        }
      },
      async *values() {
        for await (const [, h] of dir.entries()) yield h;
      },
      async getFileHandle(fileName: string, opts?: { create?: boolean }) {
        if (opts?.create || fileName in written) {
          if (!(fileName in written)) written[fileName] = '';
          return writableHandle(fileName);
        }
        const found = files.find((f) => f.name === fileName);
        if (!found) throw new Error(`NotFoundError: File ${fileName} not found`);
        const file = toFile(found);
        return { kind: 'file', name: found.name, getFile: async () => file };
      },
      async removeEntry(fileName: string) {
        delete written[fileName];
      },
    };

    (window as unknown as { showDirectoryPicker: () => Promise<unknown> }).showDirectoryPicker =
      async () => dir;
  }, fixtures);
}

async function loadList(page: Page, csv: string, name: string) {
  await page.setInputFiles('[data-testid="consented-list-input"]', {
    name,
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  });
  await expect(page.getByTestId('proceed-button')).toBeEnabled();
  await page.getByTestId('proceed-button').click();
  await expect(page.getByTestId('tagging-workspace')).toBeVisible();
}

async function tag(page: Page, assetId: string, personIds: string[]) {
  await page.getByTestId(`workspace-asset-item-${assetId}`).click();
  for (const personId of personIds) {
    await page.getByTestId(`select-person-btn-${personId}`).click();
  }
}

test.describe('T-17: participant no longer on a fresh consented list (R-42)', () => {
  test.skip(({ browserName }) => browserName === 'firefox', 'FSA API is not supported in Firefox');

  test('flags withdrawn tags, blocks save until reset, then saves a sheet that validates', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.clock.setFixedTime(new Date('2026-11-05T12:00:00Z'));
    await installImageFolder(page);
    await page.goto('/');
    await page.getByTestId('open-folder-button').click();
    await expect(page.getByTestId('folder-name')).toContainText('sample-collection');

    // 1. Person 001 has consented and is tagged.
    await loadList(page, sampleListCsv, 'consented_list.sample.csv');
    await tag(page, 'IMG-0001.png', [PERSON_001, PERSON_002]);
    await tag(page, 'IMG-0002.png', [PERSON_001, PERSON_002]);
    await tag(page, 'IMG-0003.png', [PERSON_002]);
    await page.getByTestId('workspace-asset-item-IMG-0004.png').click();
    await page.getByTestId('no-person-toggle').click();
    await expect(page.getByTestId('ineligible-batch-banner')).toHaveCount(0);

    // 2-3. A fresh list is imported; Person 001 has withdrawn and is not on it.
    await page.getByTestId('back-to-start-btn').click();
    await loadList(page, freshListCsv, 'consented_list.fresh.csv');

    // 4. Flagged rather than shown as a generic "Participant".
    await expect(page.getByTestId('ineligible-batch-summary')).toContainText(
      '2 assets have 2 tagged participants who are no longer eligible: not on the current consented list'
    );
    await expect(page.getByTestId('workspace-asset-status-IMG-0001.png')).toHaveText(
      'tag not eligible — reset tags'
    );
    await page.getByTestId('workspace-asset-item-IMG-0001.png').click();
    await expect(page.getByTestId(`selected-person-chip-${PERSON_001}`)).toHaveText(
      'Not on current list'
    );
    await expect(page.getByTestId(`remove-person-btn-${PERSON_001}`)).toHaveCount(0);

    // "Show affected" filters the list to the two flagged assets.
    await page.getByTestId('ineligible-show-btn').click();
    await expect(page.locator('[data-testid^="workspace-asset-item-"]')).toHaveCount(2);
    await expect(page.getByTestId('asset-status-filter')).toHaveValue('ineligible');
    await page.getByTestId('asset-status-filter').selectOption('all');

    // Save is blocked until the tags are reset: no consent_id can be looked up for 001 (E09).
    await page.getByTestId('go-to-review-btn').click();
    await expect(page.getByTestId('save-sheet-btn')).toBeDisabled();
    await expect(page.getByTestId('review-errors')).toContainText('[E09]');
    await page.getByTestId('review-back-to-workspace-btn').click();

    // Nothing changes until the agent confirms.
    await page.getByTestId('ineligible-batch-reset-btn').click();
    await page.getByTestId('ineligible-batch-cancel-btn').click();
    await expect(page.getByTestId('ineligible-batch-banner')).toBeVisible();
    await page.getByTestId('ineligible-batch-reset-btn').click();
    await page.getByTestId('ineligible-batch-confirm-btn').click();
    await expect(page.getByTestId('ineligible-batch-banner')).toHaveCount(0);

    await page.getByTestId('workspace-asset-item-IMG-0001.png').click();
    await expect(page.getByTestId(`selected-person-chip-${PERSON_001}`)).toHaveCount(0);
    await expect(page.getByTestId(`selected-person-chip-${PERSON_002}`)).toBeVisible();
    await expect(page.getByTestId('bystander-count-value')).toHaveText('1');

    // The progress file now holds the reset: identifiers only, a bystander, no 001.
    await expect
      .poll(async () => {
        const files = await page.evaluate(() => window.__dctWrittenFiles ?? {});
        return files['.dct-progress.json'] ?? '';
      })
      .toContain('"bystander_count": 1');
    const progress = await page.evaluate(() => window.__dctWrittenFiles?.['.dct-progress.json'] ?? '');
    expect(progress).not.toContain(PERSON_001);
    expect(progress).not.toContain('Synthetic Person');

    // Save and check the sheet with the reference validator against the fresh list.
    await page.getByTestId('go-to-review-btn').click();
    await expect(page.getByTestId('save-sheet-btn')).toBeEnabled();
    await page.getByTestId('save-sheet-btn').click();
    await expect(page.getByTestId('saved-file-name')).toBeVisible();
    const written = await page.evaluate(() => window.__dctWrittenFiles ?? {});
    const exportName = Object.keys(written).find((name) => name.startsWith('asset_export_'));
    expect(exportName).toBeTruthy();
    const sheet = written[exportName!] ?? '';
    expect(sheet).not.toContain(PERSON_001);

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dct-ineligible-'));
    try {
      const listPath = path.join(tempDir, 'consented_list.fresh.csv');
      const exportPath = path.join(tempDir, exportName!);
      fs.writeFileSync(listPath, freshListCsv, 'utf8');
      fs.writeFileSync(exportPath, sheet, 'utf8');
      const output = execFileSync(
        'python',
        [
          path.resolve(__dirname, '../tools/validate_export.py'),
          '--list',
          listPath,
          '--export',
          exportPath,
          '--now',
          '2026-11-05T12:00:00Z',
        ],
        { encoding: 'utf8' }
      );
      // IMG-0001/0002: 002 + bystander (4 rows); IMG-0003: 002; IMG-0004: no_person
      expect(output).toContain('VALID: 6 rows, 4 assets, 0 errors, 1 warnings');
      expect(output).toContain('IMG-0001.png');
      expect(output).toContain('IMG-0002.png');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
