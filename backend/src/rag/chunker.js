'use strict';

/**
 * Turn a document into retrieval-sized chunks.
 *
 *  - strips front matter, comments, JSX/shortcode noise, images; flattens links
 *  - splits on headings so every chunk knows where it came from ("Hooks > useEffect")
 *  - packs paragraphs up to ~TARGET tokens (hard cap MAX, well under the embedder's 2048)
 *  - never splits inside a code fence unless the fence alone exceeds the cap
 *  - carries a small overlap between consecutive chunks of the same section
 */

const TARGET_TOKENS = 500;
const MAX_TOKENS = 800;
const MIN_TOKENS = 80;
const OVERLAP_TOKENS = 60;

const tokens = (s) => Math.ceil(s.length / 4);

/** Remove markup that is noise for retrieval; keep prose and code. */
function cleanMarkdown(raw) {
  let t = String(raw ?? '').replace(/\r\n?/g, '\n');
  t = t.replace(/^\uFEFF/, '');
  t = t.replace(/^---\n[\s\S]*?\n---\n/, ''); //                 YAML front matter
  t = t.replace(/<!--[\s\S]*?-->/g, ''); //                      HTML comments
  t = t.replace(/\{\/\*[\s\S]*?\*\/\}/g, ''); //                 MDX comments
  t = t.replace(/\{\{[<%][\s\S]*?[>%]\}\}/g, ''); //            Hugo shortcodes
  t = t.replace(/^\s*import\s.+from\s.+;?\s*$/gm, ''); //        MDX imports
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ''); //                 images
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'); //              [text](url) → text
  t = t.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1'); //             [text][ref] → text
  t = t.replace(/^\[[^\]]+\]:\s+\S+.*$/gm, ''); //               reference definitions
  t = t.replace(/^\s*<\/?[A-Z][A-Za-z0-9]*(\s[^>]*)?\/?>\s*$/gm, ''); // lone JSX component tags
  t = t.replace(/^\s*:{3,}\s*\w*\s*$/gm, ''); //                 ::: admonition fences
  t = t.replace(/^\s*-{3,}\s*$/gm, ''); //                        horizontal rules
  t = t.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n');
  return t.trim();
}

/** Split into [{ headingPath, body }] sections, respecting fenced code blocks. */
function splitSections(text) {
  const lines = text.split('\n');
  const sections = [];
  const stack = []; // [{ level, title }]
  let buf = [];
  let inFence = false;

  const flush = () => {
    const body = buf.join('\n').trim();
    if (body) sections.push({ headingPath: stack.map((h) => h.title).join(' > '), body });
    buf = [];
  };

  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const m = !inFence && /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) {
      flush();
      const level = m[1].length;
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      // Strip emphasis/code markers, but keep underscores: in technical docs they are part of
      // identifiers (ERR_INVALID_ARG_TYPE, __dirname) that retrieval needs to match exactly.
      stack.push({ level, title: m[2].replace(/[`*]/g, '').replace(/^_(.+)_$/, '$1').trim() });
    } else {
      buf.push(line);
    }
  }
  flush();
  return sections;
}

/** Paragraph-ish blocks; a code fence is one block. */
function toBlocks(body) {
  const blocks = [];
  let cur = [];
  let inFence = false;
  const push = () => {
    const b = cur.join('\n').trim();
    if (b) blocks.push(b);
    cur = [];
  };
  for (const line of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      if (!inFence) push();
      inFence = !inFence;
      cur.push(line);
      if (!inFence) push();
      continue;
    }
    if (!inFence && line.trim() === '') push();
    else cur.push(line);
  }
  push();
  return blocks;
}

/** Hard-split an oversized block (e.g. a huge code fence or table) on line boundaries. */
function splitOversized(block) {
  if (tokens(block) <= MAX_TOKENS) return [block];
  const out = [];
  let cur = [];
  for (const line of block.split('\n')) {
    if (tokens(cur.join('\n') + '\n' + line) > MAX_TOKENS && cur.length) {
      out.push(cur.join('\n'));
      cur = [];
    }
    // a single absurdly long line: slice it
    if (tokens(line) > MAX_TOKENS) {
      for (let i = 0; i < line.length; i += MAX_TOKENS * 4) out.push(line.slice(i, i + MAX_TOKENS * 4));
    } else cur.push(line);
  }
  if (cur.length) out.push(cur.join('\n'));
  return out;
}

/**
 * @param {string} rawText markdown / plain text
 * @returns {Array<{ ordinal:number, headingPath:string, text:string, tokenEstimate:number }>}
 */
function chunkDocument(rawText, { target = TARGET_TOKENS, minTokens = MIN_TOKENS, overlap = OVERLAP_TOKENS } = {}) {
  const clean = cleanMarkdown(rawText);
  const chunks = [];

  for (const section of splitSections(clean)) {
    const blocks = toBlocks(section.body).flatMap(splitOversized);
    let cur = [];
    let curTokens = 0;

    const emit = () => {
      const text = cur.join('\n\n').trim();
      if (text) chunks.push({ headingPath: section.headingPath, text });
    };

    for (const block of blocks) {
      const bt = tokens(block);
      if (curTokens + bt > target && cur.length) {
        emit();
        // overlap: carry trailing prose blocks (not code) into the next chunk
        const carry = [];
        let carried = 0;
        for (let i = cur.length - 1; i >= 0 && carried < overlap; i--) {
          if (/^\s*(```|~~~)/.test(cur[i])) break;
          carry.unshift(cur[i]);
          carried += tokens(cur[i]);
        }
        cur = carried <= overlap * 2 ? carry : [];
        curTokens = cur.reduce((n, b) => n + tokens(b), 0);
      }
      cur.push(block);
      curTokens += bt;
    }
    emit();
  }

  // Consolidate small fragments. Pages made of many tiny sections (e.g. one heading per error
  // code) would otherwise produce hundreds of low-value chunks. A small chunk is merged into its
  // neighbour while the result stays under the target size; the merged-in section keeps its
  // heading as a line of text, so no context is lost. Same-section fragments merge silently.
  const SMALL = Math.max(minTokens * 2, 160);
  const commonPath = (a, b) => {
    const pa = a.split(' > ');
    const pb = b.split(' > ');
    const out = [];
    for (let i = 0; i < Math.min(pa.length, pb.length) && pa[i] === pb[i]; i++) out.push(pa[i]);
    return out.join(' > ');
  };
  const merged = [];
  for (const c of chunks) {
    const prev = merged[merged.length - 1];
    const sameSection = prev && prev.headingPath === c.headingPath;
    const labelCost = Math.ceil(c.headingPath.split(' > ').pop().length / 4) * 2 + 4; // heading lines (ours and the first one's) we may add
    const fits = prev && tokens(prev.text) + tokens(c.text) + labelCost <= target;
    const eitherSmall = prev && (tokens(c.text) < SMALL || tokens(prev.text) < SMALL);
    if (prev && sameSection && tokens(c.text) < minTokens && tokens(prev.text) + tokens(c.text) <= MAX_TOKENS) {
      prev.text += '\n\n' + c.text;
    } else if (prev && !sameSection && fits && eitherSmall) {
      const lastOf = (path) => path.split(' > ').pop();
      if (!prev.labelled && lastOf(prev.headingPath)) prev.text = `${lastOf(prev.headingPath)}\n${prev.text}`;
      prev.labelled = true;
      const label = lastOf(c.headingPath);
      prev.text += '\n\n' + (label ? `${label}\n` : '') + c.text;
      prev.headingPath = commonPath(prev.headingPath, c.headingPath);
    } else merged.push({ ...c });
  }

  return merged
    .filter((c) => c.text.replace(/\s/g, '').length >= 40)
    .map((c, i) => ({ ordinal: i, headingPath: c.headingPath, text: c.text, tokenEstimate: tokens(c.text) }));
}

module.exports = { chunkDocument, cleanMarkdown, tokens, MAX_TOKENS, TARGET_TOKENS };
