import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';

import { appConfigDb } from '@/modules/database/index.js';
import { connectZoteroCloud, listZoteroLibrary, parseZoteroSync, readZoteroPaper, syncZoteroPaper, zoteroCloudStatus } from '@/modules/paper-library/services/zotero-cloud.service.js';

function testPdf(): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /CropBox [50 100 550 700] /Rotate 90 >>',
  ];
  let text = '%PDF-1.4\n';
  const offsets = objects.map((value, i) => {
    const offset = text.length;
    text += (i + 1) + ' 0 obj\n' + value + '\nendobj\n';
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const xref = text.length;
  text += 'xref\n0 4\n0000000000 65535 f \n' + offsets.join('')
    + 'trailer\n<< /Size 4 /Root 1 0 R /ID [<88888888888888888888888888888888><88888888888888888888888888888888>] >>\n'
    + 'startxref\n' + xref + '\n%%EOF\n';
  return Buffer.from(text);
}

test('Zotero cloud sync scopes credentials, merges tags, transmits PDF coordinates, and is retry-safe', async (t) => {
  const store = new Map<string, string>();
  t.mock.method(appConfigDb, 'get', (key: string) => store.get(key) ?? null);
  t.mock.method(appConfigDb, 'set', (key: string, value: string) => { store.set(key, value); });
  t.mock.method(appConfigDb, 'getOrCreateJwtSecret', () => 'test-signing-secret');
  const pdf = testPdf();
  const checksum = createHash('md5').update(pdf).digest('hex');
  const tags: { tag: string; type?: number }[] = [{ tag: 'existing', type: 1 }];
  const paper = { key: 'PAPER234', version: 11, data: { itemType: 'journalArticle', title: 'Test paper', DOI: '10.1234/control', tags } };
  const cloud = new Map<string, { key: string; version: number; data: Record<string, unknown> }>();
  let patchCount = 0;
  let publishCount = 0;
  let nextVersion = 13;
  const apiKey = 'SyntheticOnlyNotAnAccountKey123';
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const target = new URL(url);
    assert.equal(target.origin, 'https://api.zotero.org');
    assert.equal(new Headers(options.headers).get('Zotero-API-Key'), apiKey);
    if (target.pathname === '/keys/current') return Response.json({ userID: 123, username: 'Test account',
      access: { user: { library: true, notes: true, write: true } } });
    if (target.pathname === '/users/123/items/top') {
      assert.equal(target.searchParams.get('q'), '10.1234/control');
      return Response.json([paper]);
    }
    if (target.pathname === '/users/123/collections/TEST2345/items/top') {
      assert.equal(options.method, undefined);
      assert.equal(target.searchParams.get('tag'), 'event');
      assert.equal(target.searchParams.get('itemType'), '-attachment');
      return Response.json([paper], { headers: { 'Total-Results': '2' } });
    }
    if (target.pathname === '/users/123/items/PAPER234') {
      if (options.method === 'PATCH') {
        assert.equal(new Headers(options.headers).get('If-Unmodified-Since-Version'), '11');
        const { tags } = JSON.parse(options.body as string);
        assert.deepEqual(tags, [{ tag: 'existing', type: 1 }, { tag: 'event' }]);
        paper.data.tags = tags;
        paper.version++;
        patchCount++;
        return new Response(null, { status: 204 });
      }
      return Response.json(paper);
    }
    if (target.pathname === '/users/123/items/PAPER234/children') {
      const attachment = { key: 'PDFPASS2', version: 8, data: { itemType: 'attachment', contentType: 'application/pdf', md5: checksum } };
      return Response.json(target.searchParams.has('itemType') ? [attachment]
        : [attachment, ...Array.from(cloud.values()).filter(({ data }) => data.itemType === 'note')]);
    }
    if (target.pathname === '/users/123/items/PDFPASS2/children') {
      assert.equal(target.searchParams.get('itemType'), 'annotation');
      return Response.json(Array.from(cloud.values()).filter(({ data }) => data.itemType === 'annotation'));
    }
    if (target.pathname === '/users/123/items' && options.method === 'POST') {
      publishCount++;
      const entries = JSON.parse(options.body as string) as { key: string; version: number; [field: string]: unknown }[];
      const successful = Object.fromEntries(entries.map(({ key, version, ...data }, i) => {
        assert.equal(version, cloud.get(key)?.version ?? 0);
        if (data.itemType === 'annotation') {
          assert.equal(data.parentItem, 'PDFPASS2');
          assert.deepEqual(JSON.parse(data.annotationPosition as string), { pageIndex: 0, rects: [[150,160,350,340]] });
        } else {
          assert.equal(data.parentItem, 'PAPER234');
          assert.match(String(data.note), /&lt;example&gt;/);
        }
        const item = { key, version: nextVersion++, data };
        cloud.set(key, item);
        return [i, item];
      }));
      return Response.json({ successful, unchanged: {}, failed: {} });
    }
    if (target.pathname === '/users/123/items') {
      const keys = target.searchParams.get('itemKey')?.split(',') ?? [];
      return Response.json(keys.flatMap((key) => cloud.has(key) ? [cloud.get(key)] : []));
    }
    throw new Error('Unexpected test request: ' + target.pathname);
  });

  const signal = new AbortController().signal;
  assert.deepEqual(await connectZoteroCloud(17, apiKey, signal), { connected: true, name: 'Test account' });
  assert.equal([...store.values()].some((value) => value.includes(apiKey)), false);
  assert.deepEqual(zoteroCloudStatus(18), { connected: false });

  const sync = parseZoteroSync({
    reference: '10.1234/control', tags: ['existing', 'event'],
    workspace: { projectId: 'test', path: 'paper.pdf', edition: '["88888888888888888888888888888888",null]' },
    notes: [
      { id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', category: 'method', page: 1, quote: 'event',
        comment: 'My comment', region: '0.1,0.2,0.3,0.4' },
      { id: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb', category: 'idea', page: 1, comment: '<example>' },
    ],
  });
  const openFile = async () => ({ size: pdf.length, contentType: 'application/pdf', stream: Readable.from([pdf]) });
  const first = await syncZoteroPaper(17, sync, signal, openFile);
  assert.deepEqual([first.tagsAdded, first.highlights, first.childNotes, first.conflicts, first.failed], [1, 1, 1, 0, 0]);
  const retry = await syncZoteroPaper(17, sync, signal, openFile);
  assert.deepEqual([retry.tagsAdded, retry.highlights, retry.childNotes, retry.conflicts, retry.failed], [0, 1, 1, 0, 0]);
  assert.equal(patchCount, 1);
  assert.equal(publishCount, 1);
  const page = await listZoteroLibrary(17, { collection: 'TEST2345', tag: 'event', limit: 1, start: 0 }, signal);
  assert.equal(page.nextStart, 1);
  assert.deepEqual(page.items.map(({ key }) => key), ['PAPER234']);
  const readback = await readZoteroPaper(17, paper.key, true, signal);
  assert.ok('pdfs' in readback && readback.pdfs && readback.notes);
  assert.equal(readback.pdfs[0].annotations[0].comment, 'My comment');
  assert.match(String(readback.notes[0].html), /&lt;example&gt;/);
  assert.equal(publishCount, 1);
  const annotation = [...cloud.values()].find((item) => item.data.itemType === 'annotation')!;
  annotation.version++;
  annotation.data.annotationComment = 'Edited in Zotero';
  const conflict = await syncZoteroPaper(17, sync, signal, openFile);
  assert.equal(conflict.conflicts, 1);
  assert.equal(publishCount, 1);
});
