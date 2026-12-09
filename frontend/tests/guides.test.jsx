import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { accessibilityViolations } from './setup';
import SourceLink, { guideSlug } from '../src/components/SourceLink';
import Markdown, { parseBlocks } from '../src/components/Markdown';
import GuidePage from '../src/pages/GuidePage';

const inRouter = (ui) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe('source links', () => {
  it('sends project guides to the in-app guide page, in a new tab', () => {
    expect(guideSlug('corpus://authored/api-design-and-security.md')).toBe('api-design-and-security');
    inRouter(<SourceLink url="corpus://authored/api-design-and-security.md">API guide</SourceLink>);
    const a = screen.getByRole('link', { name: 'API guide' });
    expect(a.getAttribute('href')).toBe('/guides/api-design-and-security');
    expect(a.getAttribute('target')).toBe('_blank');
  });

  it('opens https sources directly and never turns other schemes into links', () => {
    inRouter(<><SourceLink url="https://www.rfc-editor.org/rfc/rfc6749.txt">RFC 6749</SourceLink><SourceLink url="javascript:alert(1)">Bad</SourceLink><SourceLink url="corpus://authored/../x.md">Odd</SourceLink></>);
    expect(screen.getByRole('link', { name: 'RFC 6749' }).getAttribute('href')).toBe('https://www.rfc-editor.org/rfc/rfc6749.txt');
    expect(screen.queryByRole('link', { name: 'Bad' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Odd' })).toBeNull();
  });
});

describe('markdown for study guides', () => {
  const md = '# Title\n\nIntro with **bold** and `code`.\n\n## Lists\n\n- one\n- two\n  continued\n\n1. first\n2. second\n';

  it('parses headings, paragraphs and both list kinds', () => {
    expect(parseBlocks(md).map((b) => b.type)).toEqual(['h', 'p', 'h', 'ul', 'ol']);
    expect(parseBlocks(md)[3].items).toEqual(['one', 'two continued']);
  });

  it('renders elements, never raw HTML', () => {
    const { container } = render(<Markdown source={'Text <img src=x onerror=alert(1)> **<b>x</b>**'} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
    render(<Markdown source={md} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Title' })).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
  });
});

describe('guide page', () => {
  afterEach(() => vi.unstubAllGlobals());
  const open = (slug) =>
    render(<MemoryRouter initialEntries={[`/guides/${slug}`]}><Routes><Route path="/guides/:slug" element={<GuidePage />} /></Routes></MemoryRouter>);

  it('loads and shows a guide, accessibly', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ data: { slug: 'g', title: 'Guide', markdown: '# Guide\n\nBody text.' } }) })));
    const { container } = open('g');
    expect(await screen.findByRole('heading', { name: 'Guide' })).toBeTruthy();
    expect(fetch.mock.calls[0][0]).toMatch(/\/public\/guides\/g$/);
    expect(await accessibilityViolations(container)).toEqual([]);
  });

  it('says so when a guide does not exist', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
    open('nope');
    expect(await screen.findByText('Guide not found')).toBeTruthy();
  });
});
