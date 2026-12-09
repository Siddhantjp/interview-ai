'use strict';

/**
 * Model-written prose with a length limit: shorten instead of rejecting. A whole report or interview summary
 * must not be thrown away because one sentence ran long (seen live: every report commentary fell back to
 * rules because a "next step" exceeded its limit).
 */

const { z } = require('zod');

/** Keep whole sentences that fit; otherwise cut at a word boundary and add "…". */
function fitProse(text, max) {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const sentence = head.search(/[.!?](?=\s[^.!?]*$)/); // last sentence end followed by more text
  if (sentence >= max * 0.5) return head.slice(0, sentence + 1);
  const word = head.slice(0, max - 1).replace(/\s+\S*$/, '');
  return `${word}…`;
}

/** A zod string of at least `min` characters, shortened to at most `max`. */
const prose = (min, max) => z.string().trim().min(min).transform((s) => fitProse(s, max));

module.exports = { fitProse, prose };
