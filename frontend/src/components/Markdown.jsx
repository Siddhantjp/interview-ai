/**
 * A small, safe markdown renderer for the project's own study guides: headings, paragraphs, bullet and
 * numbered lists, **bold** and `code`. It builds React elements (never raw HTML), so text cannot inject markup.
 */

function inline(text, keyBase) {
  const out = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let m;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('**')) out.push(<strong key={`${keyBase}-${i++}`} className="text-white font-semibold">{tok.slice(2, -2)}</strong>);
    else out.push(<code key={`${keyBase}-${i++}`} className="rounded-md bg-white/[0.06] px-1.5 py-0.5 font-mono text-[0.82em] text-volt-300">{tok.slice(1, -1)}</code>);
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Split markdown into blocks: heading, paragraph, ul, ol. */
export function parseBlocks(md) {
  const blocks = [];
  let para = [];
  let list = null;
  const flushPara = () => {
    if (para.length) blocks.push({ type: 'p', text: para.join(' ') });
    para = [];
  };
  const flushList = () => {
    if (list) blocks.push(list);
    list = null;
  };
  for (const raw of String(md).replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    const ul = /^\s*[-*]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) {
      flushPara();
      flushList();
    } else if (h) {
      flushPara();
      flushList();
      blocks.push({ type: 'h', level: h[1].length, text: h[2] });
    } else if (ul || ol) {
      flushPara();
      const type = ul ? 'ul' : 'ol';
      if (!list || list.type !== type) {
        flushList();
        list = { type, items: [] };
      }
      list.items.push((ul || ol)[1]);
    } else if (list && /^\s{2,}\S/.test(raw)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`; // continuation of a list item
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return blocks;
}

const HEADING = {
  1: 'display-lg pb-6',
  2: 'font-display text-3xl font-semibold tracking-[-0.025em] text-white pt-10 border-t border-white/10 mt-6',
  3: 'font-display text-xl font-semibold tracking-[-0.015em] text-white pt-4',
};

export default function Markdown({ source }) {
  return (
    <div className="space-y-4 text-[16px] leading-[1.75] text-ink-200">
      {parseBlocks(source).map((b, i) => {
        if (b.type === 'h') {
          const Tag = `h${Math.min(b.level, 6)}`;
          return <Tag key={i} className={HEADING[b.level] || HEADING[3]}>{inline(b.text, i)}</Tag>;
        }
        if (b.type === 'ul' || b.type === 'ol') {
          const Tag = b.type;
          return (
            <Tag key={i} className={`${b.type === 'ul' ? 'list-disc' : 'list-decimal'} space-y-2 pl-6 marker:text-volt-400`}>
              {b.items.map((it, j) => <li key={j}>{inline(it, `${i}-${j}`)}</li>)}
            </Tag>
          );
        }
        return <p key={i}>{inline(b.text, i)}</p>;
      })}
    </div>
  );
}
