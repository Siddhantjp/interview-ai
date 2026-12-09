'use strict';

/**
 * Turn an uploaded document into plain text.
 *   PDF  → embedded text; if the PDF is a scan (almost no text), OCR the first pages
 *   DOCX → mammoth
 *   TXT  → utf-8
 * File type is decided from content (magic bytes), never from the client-declared MIME type.
 */

const { PDFParse } = require('pdf-parse');
const { badRequest, unprocessable } = require('../lib/errors');
const logger = require('../lib/logger');

const MAX_TEXT_CHARS = 60_000;
const MIN_PDF_TEXT_CHARS = 200; // below this we assume a scanned PDF
const OCR_MAX_PAGES = 4;

function detectType(buffer, filename = '') {
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
    if (/\.docx$/i.test(filename)) return 'docx';
    return 'zip';
  }
  // Plain text: no NUL bytes in the first 8KB
  if (!buffer.subarray(0, 8192).includes(0)) return 'txt';
  return 'unknown';
}

const tidy = (text) =>
  String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

async function ocrPdf(buffer) {
  const { createWorker } = require('tesseract.js');
  const parser = new PDFParse({ data: buffer });
  let worker;
  try {
    const shots = await parser.getScreenshot({ scale: 2, first: OCR_MAX_PAGES, imageBuffer: true, imageDataUrl: false });
    worker = await createWorker('eng');
    const pages = [];
    for (const page of shots.pages) {
      const { data } = await worker.recognize(Buffer.from(page.data));
      pages.push(data.text);
    }
    return pages.join('\n\n');
  } finally {
    await worker?.terminate().catch(() => {});
    await parser.destroy().catch(() => {});
  }
}

async function pdfToText(buffer) {
  let text = '';
  const parser = new PDFParse({ data: buffer });
  try {
    text = tidy((await parser.getText()).text);
  } catch (err) {
    if (/password/i.test(err.message)) throw badRequest('This PDF is password-protected. Remove the password and try again.');
    throw badRequest('This PDF is corrupted or unreadable.');
  } finally {
    await parser.destroy().catch(() => {});
  }

  if (text.length >= MIN_PDF_TEXT_CHARS) return { text, method: 'pdf' };

  logger.info({ chars: text.length }, 'PDF has little embedded text — falling back to OCR');
  try {
    const ocr = tidy(await ocrPdf(buffer));
    if (ocr.length > text.length) return { text: ocr, method: 'ocr' };
  } catch (err) {
    logger.warn({ err: err.message }, 'OCR failed');
  }
  if (!text) {
    throw unprocessable('Could not read any text from this PDF, even with OCR. Try a text-based PDF or DOCX.');
  }
  return { text, method: 'pdf' };
}

async function docxToText(buffer) {
  const mammoth = require('mammoth');
  try {
    const { value } = await mammoth.extractRawText({ buffer });
    return { text: tidy(value), method: 'docx' };
  } catch {
    throw badRequest('This DOCX file is corrupted or unreadable.');
  }
}

/**
 * @param {Buffer} buffer
 * @param {{ filename?: string, allow?: string[] }} [opts] allow: subset of ['pdf','docx','txt']
 * @returns {Promise<{ text: string, method: 'pdf'|'ocr'|'docx'|'txt', type: string }>}
 */
async function extractText(buffer, { filename = '', allow = ['pdf', 'docx', 'txt'] } = {}) {
  const type = detectType(buffer, filename);
  if (!allow.includes(type)) {
    throw badRequest(`Unsupported file type. Please upload ${allow.map((t) => t.toUpperCase()).join(', ')}.`);
  }

  let result;
  if (type === 'pdf') result = await pdfToText(buffer);
  else if (type === 'docx') result = await docxToText(buffer);
  else result = { text: tidy(buffer.toString('utf8')), method: 'txt' };

  if (!result.text) throw unprocessable('The document appears to be empty.');
  return { ...result, type, text: result.text.slice(0, MAX_TEXT_CHARS) };
}

module.exports = { extractText, detectType, MAX_TEXT_CHARS };
