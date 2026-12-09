'use strict';

const { convert } = require('html-to-text');

/** Emit headings as markdown ("## Title") so the chunker can build heading paths. */
function mdHeading(elem, walk, builder, formatOptions) {
  builder.openBlock({ leadingLineBreaks: 2 });
  builder.addInline('#'.repeat(formatOptions.level || 2) + ' ');
  walk(elem.children, builder);
  builder.closeBlock({ trailingLineBreaks: 1 });
}

/** Keep code blocks fenced so they stay intact through chunking. */
function mdPre(elem, walk, builder) {
  builder.openBlock({ leadingLineBreaks: 2 });
  builder.addLiteral('```');
  builder.addLiteral('\n');
  walk(elem.children, builder);
  builder.addLiteral('\n```');
  builder.closeBlock({ trailingLineBreaks: 2 });
}

/**
 * Convert a documentation HTML page to markdown-ish text.
 * @param {string} html
 * @param {{ selector?: string }} [opts] CSS selector of the main content element
 */
function htmlDocToMarkdown(html, { selector } = {}) {
  return convert(html, {
    wordwrap: false,
    baseElements: selector ? { selectors: [selector], returnDomByDefault: true } : { returnDomByDefault: true },
    formatters: { mdHeading, mdPre },
    selectors: [
      ...[1, 2, 3, 4, 5, 6].map((n) => ({ selector: `h${n}`, format: 'mdHeading', options: { level: n } })),
      { selector: 'pre', format: 'mdPre' },
      { selector: 'a', options: { ignoreHref: true } },
      { selector: 'img', format: 'skip' },
      { selector: 'nav', format: 'skip' },
      { selector: 'header', format: 'skip' },
      { selector: 'footer', format: 'skip' },
      { selector: 'script', format: 'skip' },
      { selector: 'style', format: 'skip' },
      { selector: '.navheader', format: 'skip' },
      { selector: '.navfooter', format: 'skip' },
      { selector: '.headerlink', format: 'skip' },
    ],
  })
    .replace(/¶/g, '')
    .replace(/^(#{1,6} .*?)\s+#\s*$/gm, '$1') // permalink anchors
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

module.exports = { htmlDocToMarkdown };
