import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

const auth = vi.hoisted(() => ({ value: { status: 'authenticated', user: { id: 'u1', name: 'Ada' }, logout: vi.fn() } }));
vi.mock('../src/context/AuthContext', () => ({ useAuth: () => auth.value }));

const api = vi.hoisted(() => ({
  getActiveResume: vi.fn(),
  listJobDescriptions: vi.fn(),
  getOnboarding: vi.fn(),
  getModes: vi.fn(),
  getReviewSummary: vi.fn(),
  startPrepare: vi.fn(),
  getPrepareStatus: vi.fn(),
}));
vi.mock('../src/api/resumeApi', () => ({ getActiveResume: api.getActiveResume }));
vi.mock('../src/api/jobDescriptionApi', () => ({ listJobDescriptions: api.listJobDescriptions }));
vi.mock('../src/api/onboardingApi', () => ({ getOnboarding: api.getOnboarding }));
vi.mock('../src/api/testApi', () => ({
  getModes: api.getModes,
  getReviewSummary: api.getReviewSummary,
  startPrepare: api.startPrepare,
  getPrepareStatus: api.getPrepareStatus,
}));

import { SessionProvider, useSession } from '../src/context/SessionContext';
import CommandPalette, { fuzzyScore } from '../src/components/CommandPalette';
import SessionHydrator from '../src/components/SessionHydrator';
import ModeSelect from '../src/pages/ModeSelect';

function Where() {
  const loc = useLocation();
  return <p data-testid="where">{loc.pathname + loc.search}</p>;
}
function ShowSession() {
  const { session } = useSession();
  return <pre data-testid="session">{JSON.stringify(session)}</pre>;
}
const shell = (ui, path = '/') => (
  <SessionProvider>
    <MemoryRouter initialEntries={[path]}>
      {ui}
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>
  </SessionProvider>
);

beforeEach(() => {
  localStorage.clear();
  Object.values(api).forEach((f) => f.mockReset());
});

describe('command palette', () => {
  it('ranks word starts and runs above scattered matches, and rejects non-matches', () => {
    expect(fuzzyScore('', 'anything')).toBe(1);
    expect(fuzzyScore('prog', 'Progress')).toBeGreaterThan(fuzzyScore('prog', 'Compare roles program'));
    expect(fuzzyScore('mi', 'Mock interview')).toBeGreaterThan(0);
    expect(fuzzyScore('zzz', 'Progress')).toBe(0);
  });

  it('opens with Ctrl+K, filters as you type, and Enter goes to the highlighted page', async () => {
    render(shell(<CommandPalette />));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = await screen.findByRole('combobox', { name: 'Search pages and actions' });
    fireEvent.change(input, { target: { value: 'progr' } });
    expect(screen.getAllByRole('option')[0]).toHaveTextContent('Progress');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/progress'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('offers actions, not just pages: arrow down then Enter starts a quiz', async () => {
    render(shell(<CommandPalette />));
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const input = await screen.findByRole('combobox');
    fireEvent.change(input, { target: { value: 'start' } });
    const labels = screen.getAllByRole('option').map((o) => o.textContent);
    expect(labels.some((l) => l.includes('Start a quick quiz'))).toBe(true);
    const quiz = labels.findIndex((l) => l.includes('Start a quick quiz'));
    for (let i = 0; i < quiz; i++) fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/test?mode=quiz'));
  });

  it('Escape closes it', async () => {
    render(shell(<CommandPalette />));
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.keyDown(await screen.findByRole('combobox'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('session hydration (a returning user on a new device is not treated as new)', () => {
  it('fills in the active resume, the newest analysed role and onboarding from the server', async () => {
    api.getActiveResume.mockResolvedValue({ data: { data: { id: 'r1' } } });
    api.listJobDescriptions.mockResolvedValue([{ id: 'jd-new', status: 'processing' }, { id: 'jd-ready', status: 'ready' }]);
    api.getOnboarding.mockResolvedValue({ status: 'completed' });
    render(shell(<><SessionHydrator /><ShowSession /></>));
    await waitFor(() => expect(JSON.parse(screen.getByTestId('session').textContent)).toEqual({ resumeId: 'r1', jdId: 'jd-ready', onboarded: true }));
  });

  it('never overwrites a choice made in this browser', async () => {
    localStorage.setItem('session', JSON.stringify({ jdId: 'jd-chosen' }));
    api.getActiveResume.mockResolvedValue({ data: { data: { id: 'r1' } } });
    api.listJobDescriptions.mockResolvedValue([{ id: 'jd-other', status: 'ready' }]);
    api.getOnboarding.mockRejectedValue(new Error('offline'));
    render(shell(<><SessionHydrator /><ShowSession /></>));
    await waitFor(() => expect(JSON.parse(screen.getByTestId('session').textContent)).toMatchObject({ resumeId: 'r1', jdId: 'jd-chosen' }));
  });

  it('asks nothing when the session is already complete', async () => {
    localStorage.setItem('session', JSON.stringify({ resumeId: 'r', jdId: 'j', onboarded: true }));
    render(shell(<SessionHydrator />));
    await act(async () => {});
    expect(api.getActiveResume).not.toHaveBeenCalled();
  });
});

describe('practice hub', () => {
  const MODES = [
    { id: 'quiz', label: 'Quick quiz', description: 'Short.', count: { min: 3, default: 5, max: 10 }, feedback: 'instant' },
    { id: 'test', label: 'Skill test', description: 'Balanced.', count: { min: 10, default: 10, max: 20 }, feedback: 'end' },
    { id: 'review', label: 'Review', description: 'Missed.', count: { min: 3, default: 8, max: 15 }, feedback: 'instant' },
  ];
  beforeEach(() => {
    localStorage.setItem('session', JSON.stringify({ jdId: 'jd1' }));
    api.getModes.mockResolvedValue(MODES);
    api.listJobDescriptions.mockResolvedValue([{ id: 'jd1', role_title: 'Data Engineer', company: 'Acme', status: 'ready' }]);
    api.startPrepare.mockResolvedValue({ status: 'ready', progress: 100 });
  });

  it('recommends the skill test when nothing is due, and says what it is measuring for', async () => {
    api.getReviewSummary.mockResolvedValue({ due: 0 });
    render(shell(<ModeSelect />, '/mode'));
    expect(await screen.findByText('Data Engineer · Acme')).toBeTruthy();
    const test = screen.getByRole('heading', { name: 'Skill test' }).closest('button');
    expect(test).toHaveTextContent('Recommended');
    expect(screen.getByRole('heading', { name: 'Review' }).closest('button')).toBeDisabled();
  });

  it('recommends review when questions are due (recall is weakest right before you forget)', async () => {
    api.getReviewSummary.mockResolvedValue({ due: 3 });
    render(shell(<ModeSelect />, '/mode'));
    const review = (await screen.findByRole('heading', { name: 'Review' })).closest('button');
    expect(review).toHaveTextContent('Recommended');
    expect(review).toHaveTextContent('3 due now');
  });

  it('number keys start a mode, in the order shown', async () => {
    api.getReviewSummary.mockResolvedValue({ due: 0 });
    render(shell(<ModeSelect />, '/mode'));
    await screen.findByRole('heading', { name: 'Skill test' });
    fireEvent.keyDown(window, { key: '1' });
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/test?mode=test'));
  });
});
