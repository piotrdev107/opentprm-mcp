import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { extractPdfPages, PdfExtractionError } from '../src/io/pdf.js';
import { verifyCitations } from '../src/rules/citations.js';
import { buildTestPdf } from './helpers/make-pdf.js';

test('pdf: rejects non-PDF magic header and invalid bounds, accepts %PDF- within first 1024 bytes', async () => {
  const notPdf = new Uint8Array(Buffer.from('hello world', 'utf8'));
  await assert.rejects(() => extractPdfPages(notPdf), PdfExtractionError);

  const lateMagic = buildTestPdf({
    preambleBytes: Buffer.alloc(1024, 0x20),
    pages: [{ lines: ['Magic header past byte 1024 should be rejected.'] }],
  });
  await assert.rejects(() => extractPdfPages(lateMagic), PdfExtractionError);

  const withPreamble = buildTestPdf({
    preambleBytes: Buffer.from([0xef, 0xbb, 0xbf, 0x20, 0x0a]),
    pages: [{ lines: ['PDF preceded by a UTF-8 BOM preamble within 1024 bytes extracts cleanly.'] }],
  });
  const preambleRes = await extractPdfPages(withPreamble);
  assert.equal(preambleRes.totalPages, 1);
  assert.match(preambleRes.pages[0].text, /BOM preamble/);
  assert.equal(preambleRes.sha256, createHash('sha256').update(withPreamble).digest('hex'));
  assert.equal(preambleRes.byteLength, withPreamble.byteLength);

  const singlePage = buildTestPdf({ pages: [{ lines: ['Single page with enough text for extraction checks.'] }] });
  await assert.rejects(() => extractPdfPages(singlePage, { startPage: 2 }), PdfExtractionError);
  await assert.rejects(() => extractPdfPages(singlePage, { startPage: 0 }), PdfExtractionError);
  await assert.rejects(() => extractPdfPages(singlePage, { startPage: 1, maxChars: 0 }), PdfExtractionError);
});

test('pdf: extracts bounded windows, respects maxChars, and supports includeText: false full-window triage', async () => {
  const pdf = buildTestPdf({
    pages: [
      { lines: ['Page one contains substantial SOC 2 Type II scope information for Acme Ltd.'] },
      { lines: ['Page two describes control testing over logical access and change management.'] },
      { lines: ['Page three confirms zero exceptions were noted across the review window.'] },
    ],
  });

  const paged = await extractPdfPages(pdf, { documentId: 'soc2.pdf', startPage: 1, endPage: 2 });
  assert.equal(paged.documentId, 'soc2.pdf');
  assert.equal(paged.sha256, createHash('sha256').update(pdf).digest('hex'));
  assert.equal(paged.byteLength, pdf.byteLength);
  assert.equal(paged.totalPages, 3);
  assert.equal(paged.startPage, 1);
  assert.equal(paged.endPage, 2);
  assert.equal(paged.extractedPages, 2);
  assert.equal(paged.truncated, true);
  assert.equal(paged.nextStartPage, 3);
  assert.equal(paged.encrypted, false);
  assert.equal(paged.copyPermitted, null);
  assert.match(paged.pages[0].text, /SOC 2 Type II scope/);
  assert.match(paged.pages[1].text, /logical access/);

  const budgeted = await extractPdfPages(pdf, { startPage: 1, maxChars: 10 });
  assert.equal(budgeted.extractedPages, 1);
  assert.equal(budgeted.truncated, true);
  assert.equal(budgeted.nextStartPage, 2);
  assert.ok(budgeted.warnings.some((w) => w.includes('maxChars')));

  // includeText: false defaults to 500-page window and ignores maxChars
  const topics = ['access', 'logging', 'encryption', 'change', 'incident', 'vendor', 'backup', 'recovery'];
  const fortyPages = buildTestPdf({
    pages: Array.from({ length: 40 }, (_, i) => ({
      lines: [
        `Section ${String.fromCharCode(65 + (i % 26))}-${String.fromCharCode(65 + Math.floor(i / 26))}: ${topics[i % topics.length]} control evidence for page ${i + 1}.`,
      ],
    })),
  });
  const triageOnly = await extractPdfPages(fortyPages, { includeText: false, maxChars: 20 });
  assert.equal(triageOnly.extractedPages, 40);
  assert.equal(triageOnly.truncated, false);
  assert.equal(triageOnly.nextStartPage, null);
  assert.equal(triageOnly.pages[0].text, '');
  assert.ok(triageOnly.pages[0].charCount > 30);
  assert.equal(triageOnly.pages[0].suspectedScan, false);
});

test('pdf: defaults to a 30-page bounded window on larger PDFs when includeText is true', async () => {
  const pages = Array.from({ length: 35 }, (_, i) => ({
    lines: [`Audit page number ${i + 1} with sufficient prose to avoid scan flagging.`],
  }));
  const pdf = buildTestPdf({ pages });

  const result = await extractPdfPages(pdf);
  assert.equal(result.totalPages, 35);
  assert.equal(result.startPage, 1);
  assert.equal(result.endPage, 30);
  assert.equal(result.extractedPages, 30);
  assert.equal(result.truncated, true);
  assert.equal(result.nextStartPage, 31);
});

test('pdf: detects /PageLabels offset warning', async () => {
  const pdf = buildTestPdf({
    pageLabelsNums: '0 << /S /r >> 2 << /S /D >>',
    pages: [
      { lines: ['Front matter page one with Roman numeral label and enough text.'] },
      { lines: ['Table of contents page two with Roman numeral label and enough text.'] },
      { lines: ['Executive summary page numbered 1 in the printed footer text.'] },
    ],
  });

  const result = await extractPdfPages(pdf);
  assert.equal(result.hasPageLabels, true);
  assert.equal(result.pageLabelOffsetWarning, true);
  assert.equal(result.pages[0].pageLabel, 'i');
  assert.equal(result.pages[1].pageLabel, 'ii');
  assert.equal(result.pages[2].pageLabel, '1');
  assert.ok(result.warnings.some((w) => w.includes('page labels differ')));
});

test('pdf: detects empty scanned page and watermarked 5-page scans without mutating page text', async () => {
  const emptyScan = buildTestPdf({
    pages: [{ lines: ['Normal text page containing detailed supplier security control descriptions.'] }, { lines: [] }],
  });
  const emptyRes = await extractPdfPages(emptyScan);
  assert.deepEqual(emptyRes.scannedPagesSuspected, [2]);
  assert.equal(emptyRes.pages[1].suspectedScan, true);
  assert.ok(emptyRes.warnings.some((w) => w.includes('does not perform OCR')));

  const watermark = 'CONFIDENTIAL - ACME HOLDINGS LTD - DO NOT DISTRIBUTE';
  const watermarkedScan = buildTestPdf({
    pages: Array.from({ length: 5 }, (_, i) => ({
      lines: [watermark, `Scan ${i + 1}`],
    })),
  });
  const wmRes = await extractPdfPages(watermarkedScan);
  assert.deepEqual(wmRes.repeatedLinesDetected, [watermark]);
  assert.deepEqual(wmRes.scannedPagesSuspected, [1, 2, 3, 4, 5]);
  assert.ok(wmRes.pages[0].text.includes(watermark), 'page.text must remain unmutated for citation checks');
  assert.ok(wmRes.pages[0].effectiveCharCount < 30);
});

test('pdf: detects 2-4 page watermarked scans, dynamic digit watermarks, >5 repeated lines, and 1-page image scans', async () => {
  // 2-page scanned ISO 27001 cert with static SafeBase watermark
  const cert2p = buildTestPdf({
    pages: [
      { lines: ['CONFIDENTIAL - SAFEBASE - ACME PAYMENTS LTD'], includeImage: true },
      { lines: ['CONFIDENTIAL - SAFEBASE - ACME PAYMENTS LTD'], includeImage: true },
    ],
  });
  const cert2pRes = await extractPdfPages(cert2p);
  assert.deepEqual(cert2pRes.repeatedLinesDetected, ['CONFIDENTIAL - SAFEBASE - ACME PAYMENTS LTD']);
  assert.deepEqual(cert2pRes.scannedPagesSuspected, [1, 2]);
  assert.equal(cert2pRes.pages[0].effectiveCharCount, 0);
  assert.ok(cert2pRes.pages[0].text.includes('SAFEBASE'));

  // 3-page scanned PDF with dynamic page numbers & timestamps (no images)
  const dynamic3p = buildTestPdf({
    pages: [1, 2, 3].map((n) => ({
      lines: [`CONFIDENTIAL Downloaded 2026-12-27 14:0${n} UTC - Page ${n} of 3`, `Download ID: 9000${n}8811`],
    })),
  });
  const dynRes = await extractPdfPages(dynamic3p);
  assert.deepEqual(dynRes.scannedPagesSuspected, [1, 2, 3]);
  assert.ok(dynRes.repeatedLinesDetected.some((l) => l.includes('Page # of #')));
  assert.ok(dynRes.pages[0].text.includes('Page 1 of 3'), 'page.text must remain unmutated');

  // 5-page scan with 8 distinct repeated watermark lines (tests MAX_REPEATED_LINES = 12)
  const eightLines = [
    'CONFIDENTIAL SUPPLIER DOCUMENT',
    'DO NOT DISTRIBUTE EXTERNALLY',
    'ACME HOLDINGS LIMITED LONDON',
    'SAFEBASE TRUST CENTER EXPORT',
    'INTERNAL EVALUATION USE ONLY',
    'UNAUTHORIZED COPYING PROHIBITED',
    'STRICTLY PRIVATE AUDIT WORKPAPER',
    'PROPRIETARY SECURITY ATTESTATION',
  ];
  const multiWm = buildTestPdf({
    pages: Array.from({ length: 5 }, () => ({ lines: eightLines })),
  });
  const multiWmRes = await extractPdfPages(multiWm);
  assert.equal(multiWmRes.repeatedLinesDetected.length, 8);
  assert.deepEqual(multiWmRes.scannedPagesSuspected, [1, 2, 3, 4, 5]);

  // 1-page scanned ISO 27001 cert with image + ~80-char SafeBase watermark (< 150 chars)
  const onePageShortWm = buildTestPdf({
    pages: [
      {
        includeImage: true,
        lines: ['CONFIDENTIAL - Downloaded by analyst@acme.co.uk via SafeBase Trust Center'],
      },
    ],
  });
  const oneShortRes = await extractPdfPages(onePageShortWm);
  assert.deepEqual(oneShortRes.scannedPagesSuspected, [1]);
  assert.equal(oneShortRes.pages[0].suspectedScan, true);

  // 1-page scanned ISO 27001 cert with image + >150-char watermark boilerplate only
  const onePageLongWm = buildTestPdf({
    pages: [
      {
        includeImage: true,
        lines: [
          'CONFIDENTIAL - DO NOT DISTRIBUTE OUTSIDE APPROVED REVIEW',
          'Downloaded by analyst@acme.co.uk from SafeBase Trust Center on 2026-12-27 14:22 UTC',
          'Document ID: 9f8e7d6c-5b4a-3210-fedc-ba9876543210 - Page 1 of 1',
          'Proprietary material licensed for internal evaluation only.',
        ],
      },
    ],
  });
  const oneLongRes = await extractPdfPages(onePageLongWm);
  assert.deepEqual(oneLongRes.scannedPagesSuspected, [1]);
  assert.equal(oneLongRes.pages[0].suspectedScan, true);

  // 1-page genuine text certificate with a company logo image + real scope prose (>= 150 chars) must NOT be flagged
  const realCertWithLogo = buildTestPdf({
    pages: [
      {
        includeImage: true,
        lines: [
          'Certificate of Registration - ISO/IEC 27001:2022',
          'BSI Assurance UK Limited certifies that Acme Payments Holdings Limited operates an Information',
          'Security Management System covering payment gateway operations, settlement APIs, and customer',
          'support teams in London and Frankfurt. Issue date: 2026-01-15. Expiry date: 2029-01-14.',
        ],
      },
    ],
  });
  const realCertRes = await extractPdfPages(realCertWithLogo);
  assert.deepEqual(realCertRes.scannedPagesSuspected, []);
  assert.equal(realCertRes.pages[0].suspectedScan, false);
});

test('pdf: inserts space on same-line horizontal gaps and backward X jumps without gluing words', async () => {
  const layoutPdf = buildTestPdf({
    pages: [
      {
        lines: [],
        rawOps: [
          'BT',
          '/F1 11 Tf',
          '1 0 0 1 300 700 Tm (No exceptions noted) Tj',
          '1 0 0 1 50 700 Tm (CC6.1) Tj',
          '1 0 0 1 50 680 Tm (CC6.2) Tj',
          '1 0 0 1 160 680 Tm (Logical access controls tested) Tj',
          'ET',
        ],
      },
    ],
  });

  const res = await extractPdfPages(layoutPdf);
  assert.equal(res.pages[0].text.includes('notedCC6.1'), false);
  assert.match(res.pages[0].text, /No exceptions noted CC6\.1/);
  assert.match(res.pages[0].text, /CC6\.2 Logical access controls tested/);
});

test('pdf: detects garbled (cid:N) encoding and supports hyphenated citation checks', async () => {
  const pdf = buildTestPdf({
    pages: [
      { lines: ['Broken font glyphs (cid:12) (cid:45) (cid:88) appear in this extracted line.'] },
      { lines: ['The vendor relies on an authorised sub-', 'processor hosted in Frankfurt.'] },
    ],
  });

  const res = await extractPdfPages(pdf);
  assert.deepEqual(res.garbledPagesSuspected, [1]);
  assert.equal(res.pages[0].suspectedGarbled, true);
  assert.ok(res.warnings.some((w) => w.includes('font-encoding corruption')));

  const citations = verifyCitations(
    'sample.pdf',
    res.pages.map((p) => ({ page: p.page, text: p.text })),
    [
      { id: 'c1', quote: 'authorised subprocessor hosted in Frankfurt', citedPage: 2 },
      { id: 'c2', quote: 'authorised sub-processor hosted in Frankfurt', citedPage: 2 },
    ],
    'normalised',
    res.warnings
  );
  assert.equal(citations.summary.verified, 2);
  assert.ok(citations.warnings && citations.warnings.length > 0);
});

test('pdf: detects U+FFFD replacement-character garbled text and enforces 500-page maxWindow cap', async () => {
  const garbledPdf = buildTestPdf({
    pages: [
      {
        lines: ['Short intro text before broken glyphs.'],
        replacementCharCount: 4,
      },
    ],
  });
  const garbledRes = await extractPdfPages(garbledPdf);
  assert.deepEqual(garbledRes.garbledPagesSuspected, [1]);
  assert.equal(garbledRes.pages[0].suspectedGarbled, true);
  assert.ok(garbledRes.warnings.some((w) => w.includes('font-encoding corruption')));

  const bigPdf = buildTestPdf({
    pages: Array.from({ length: 505 }, (_, i) => ({
      lines: [`Report page ${i + 1} with sufficient prose for audit verification.`],
    })),
  });
  const capped = await extractPdfPages(bigPdf, { startPage: 1, endPage: 505, defaultWindow: 600, maxWindow: 600 });
  assert.equal(capped.totalPages, 505);
  assert.equal(capped.extractedPages, 500);
  assert.equal(capped.endPage, 500);
  assert.equal(capped.truncated, true);
  assert.equal(capped.nextStartPage, 501);
});

test('pdf: handles password-protected PDFs, informational copyPermitted=false warning, and unencrypted password flag', async () => {
  const secretPw = 'nda-secret-42';
  const wrongPw = 'wrong-secret-99';
  const encryptedPdf = buildTestPdf({
    encrypt: { userPassword: secretPw, ownerPassword: 'owner-secret-77' },
    pages: [{ lines: ['Confidential SOC 2 Type II report issued for Acme Payments Ltd.'] }],
  });

  await assert.rejects(
    () => extractPdfPages(encryptedPdf),
    (err: unknown) =>
      err instanceof PdfExtractionError && err.message.includes('password-protected') && !err.message.includes(secretPw)
  );

  await assert.rejects(
    () => extractPdfPages(encryptedPdf, { password: wrongPw }),
    (err: unknown) =>
      err instanceof PdfExtractionError &&
      err.message.includes('Incorrect password') &&
      !err.message.includes(wrongPw) &&
      !err.message.includes(secretPw)
  );

  const unlocked = await extractPdfPages(encryptedPdf, { password: secretPw });
  assert.equal(unlocked.encrypted, true);
  assert.equal(unlocked.copyPermitted, false);
  assert.match(unlocked.pages[0].text, /Acme Payments Ltd/);
  assert.ok(unlocked.warnings.some((w) => w.includes('Note for reviewer') && w.includes('restrict text copying')));
  assert.equal(JSON.stringify(unlocked).includes(secretPw), false);

  const plainPdf = buildTestPdf({
    pages: [{ lines: ['Unencrypted certificate page with sufficient text for extraction.'] }],
  });
  const plainWithUnusedPw = await extractPdfPages(plainPdf, { password: 'unused-password' });
  assert.equal(plainWithUnusedPw.encrypted, false);
  assert.equal(plainWithUnusedPw.copyPermitted, null);
});
