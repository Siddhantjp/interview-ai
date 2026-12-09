import { Link } from 'react-router-dom';

const GUIDE = /^corpus:\/\/authored\/([a-z0-9-]+)\.md$/;

/** The slug of one of the project's own study guides ("corpus://authored/<slug>.md"), or null. */
export const guideSlug = (url) => GUIDE.exec(url || '')?.[1] ?? null;

/**
 * A link to a cited source. Project guides open on the in-app guide page; other sources open the
 * original document. Both open in a new tab so an assessment in progress is never left.
 * Anything that is neither a guide nor an https address is shown as plain text, never as a link.
 */
export default function SourceLink({ url, className = 'text-volt-300 underline', children }) {
  const slug = guideSlug(url);
  if (slug) {
    return (
      <Link to={`/guides/${slug}`} target="_blank" rel="noopener noreferrer" className={className}>
        {children}
      </Link>
    );
  }
  if (!/^https:\/\//i.test(url || '')) return <span className="text-ink-400">{children}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className={className}>
      {children}
    </a>
  );
}
