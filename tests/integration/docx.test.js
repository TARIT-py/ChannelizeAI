import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { exportDocx } from '../../server/export.js';

test('DOCX is a real Word package containing heading, marks, lists, quotation and external link', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'channelizeai-docx-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'test.docx');
  const markdown = '# Article\n\nA **strong** and *emphasized* start.\n\n- Bullet\n\n3. Numbered\n\n> A quotation.\n\n[Source](https://example.org/source)\n\n```text\nfirst café\n\nsecond €\n```';
  await writeFile(path, await exportDocx(markdown));
  const unpack = async (entry) => (await promisify(execFile)('unzip', ['-p', path, entry])).stdout;
  const document = await unpack('word/document.xml');
  for (const pattern of [/Heading1/, /<w:b\/>/, /<w:i\/>/, /<w:numPr>/, /<w:pBdr>/, /A quotation/, /<w:hyperlink/]) {
    assert.match(document, pattern);
  }
  assert.match(await unpack('word/_rels/document.xml.rels'), /https:\/\/example\.org\/source/);
  assert.match(document, /first café<\/w:t>.*?<w:br\/>.*?<w:br\/>.*?second €/s);
  await assert.rejects(exportDocx(' '), { code: 'INVALID_ARTICLE' });
});
