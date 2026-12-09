'use strict';

/**
 * Candidate text goes into prompts between marker lines such as <<<CANDIDATE ... CANDIDATE>>>, and the
 * instructions tell the model that everything between them is data. That only holds if the candidate
 * cannot write the closing marker themselves and continue with instructions of their own.
 *
 * `neutralise` breaks up any run of "<<<" or ">>>" so a marker can never appear inside candidate text.
 * It changes nothing else, so ordinary answers (including code with << or >> operators) read the same.
 */
function neutralise(text) {
  return String(text ?? '').replace(/<{3,}/g, (m) => m.split('').join(' ')).replace(/>{3,}/g, (m) => m.split('').join(' '));
}

module.exports = { neutralise };
