'use strict';

const { convert } = require('html-to-text');
const { safeFetch } = require('../lib/safeFetch');
const { extractText } = require('./documentText.service');
const { unprocessable } = require('../lib/errors');

const htmlToText = (html) =>
  convert(html, {
    wordwrap: false,
    selectors: [
      { selector: 'a', options: { ignoreHref: true } },
      { selector: 'img', format: 'skip' },
      { selector: 'nav', format: 'skip' },
      { selector: 'header', format: 'skip' },
      { selector: 'footer', format: 'skip' },
      { selector: 'script', format: 'skip' },
      { selector: 'style', format: 'skip' },
      { selector: 'form', format: 'skip' },
    ],
  })
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** Download a job posting URL and return its readable text. */
async function textFromUrl(url) {
  const { body, contentType, finalUrl } = await safeFetch(url);
  const type = contentType.toLowerCase();

  let text;
  if (type.includes('html') || type.includes('xml')) text = htmlToText(body.toString('utf8'));
  else if (type.includes('pdf')) text = (await extractText(body, { allow: ['pdf'] })).text;
  else if (type.includes('text/plain')) text = body.toString('utf8').trim();
  else throw unprocessable('That link is not a web page or document we can read. Try pasting the text instead.');

  if (text.length < 200) {
    throw unprocessable(
      'We could not read enough text from that page — many job sites load content with JavaScript or require sign-in. Please paste the job description instead.'
    );
  }
  return { text: text.slice(0, 30_000), finalUrl };
}

module.exports = { textFromUrl, htmlToText };
