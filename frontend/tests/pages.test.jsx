import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SessionProvider } from '../src/context/SessionContext';
import { accessibilityViolations } from './setup';

vi.mock('../src/api/productApi');
vi.mock('../src/api/designApi');
vi.mock('../src/api/codingApi');

import * as product from '../src/api/productApi';
import * as design from '../src/api/designApi';
import * as coding from '../src/api/codingApi';
import Progress from '../src/pages/Progress';
import CompareJobs from '../src/pages/CompareJobs';
import SharedReport from '../src/pages/SharedReport';
import ResumeFeedback from '../src/pages/ResumeFeedback';
import DesignRound from '../src/pages/DesignRound';
import CodePractice from '../src/pages/CodePractice';
import SharePanel from '../src/components/SharePanel';

const wrap = (ui, path = '/', route = '*') =>
  render(<SessionProvider><MemoryRouter initialEntries={[path]}><Routes><Route path={route} element={ui} /></Routes></MemoryRouter></SessionProvider>);
const settled = () => new Promise((r) => setTimeout(r, 0));

const dashboard = {
  totals: { tests: { completed: 3, average: 7.1 }, interviews: { completed: 1, average: 6.5, last: null }, design_rounds: { completed: 0, average: null }, coding: { solved: 2, submissions: 5 } },
  weekly_tests: [{ week: '2026-10-26', tests: 2, average: 7 }], readiness: { series: [{ id: 'a', date: '2026-10-01', readiness: 50 }, { id: 'b', date: '2026-10-20', readiness: 66 }], change: 16, latest: 66 },
  reviews: { due: 2, scheduled: 5 }, activity: { streak_days: 3, active_days_last_14: 6, days: [] }, usage: { used: 1000, limit: 250000, remaining: 249000, window_hours: 24 }, preferences: { reminders: true },
};
const report = {
  id: 'r1', role: 'Backend Engineer', company: 'Acme', candidate: { name: null }, generated_at: '2026-10-30T00:00:00Z',
  readiness: { score: 71, verdict_label: 'Nearly ready', confidence: 'medium', verified_share: 40 },
  narrative: { summary: 'A solid result.', strengths: ['Go'], priorities: ['Kafka'] },
  requirements: [{ name: 'go', display: 'Go', importance: 'must_have', level: 7 }, { name: 'kafka', display: 'Kafka', importance: 'nice_to_have', level: null }],
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe('progress dashboard', () => {
  it('shows totals, streak and trend, and switches reminders off and on', async () => {
    product.getProgress.mockResolvedValue(dashboard);
    product.getJdCoverage.mockResolvedValue(null);
    product.setReminders.mockResolvedValue({ reminders: false });
    const user = userEvent.setup();
    const { container } = wrap(<Progress />);
    expect(await screen.findByRole('heading', { level: 1, name: /Your progress/ })).toBeInTheDocument();
    expect(screen.getByText('3-day streak', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('+16 points since your first report')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Readiness over time: 50 on .*66 on/ })).toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: /E-mail reminders/ });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(toggle);
    expect(product.setReminders).toHaveBeenCalledWith(false);
    await waitFor(() => expect(screen.getByRole('button', { name: /E-mail reminders/ })).toHaveAttribute('aria-pressed', 'false'));
    expect(await accessibilityViolations(container)).toEqual([]);
  });

  it('copes with a brand new account', async () => {
    product.getProgress.mockResolvedValue({ ...dashboard, totals: { tests: { completed: 0, average: null }, interviews: { completed: 0, average: null, last: null }, design_rounds: { completed: 0, average: null }, coding: { solved: 0, submissions: 0 } }, weekly_tests: [], readiness: { series: [], change: null, latest: null }, reviews: { due: 0, scheduled: 0 }, activity: { streak_days: 0, active_days_last_14: 0, days: [] } });
    const { container } = wrap(<Progress />);
    expect(await screen.findByText('No tests in the last 8 weeks.')).toBeInTheDocument();
    expect(screen.getByText(/Generate a report at different times/)).toBeInTheDocument();
    expect(await accessibilityViolations(container)).toEqual([]);
  });
});

describe('comparing jobs', () => {
  const jds = [{ id: 'j1', role_title: 'Go dev', company: 'A', status: 'ready', created_at: '2026-10-01' }, { id: 'j2', role_title: 'Rust dev', company: 'B', status: 'ready', created_at: '2026-10-02' }, { id: 'j3', role_title: 'Still analysing', status: 'processing', created_at: '2026-10-03' }];

  it('needs two choices, shows only analysed jobs, and presents the comparison', async () => {
    product.listJobDescriptions.mockResolvedValue(jds);
    product.compareJobs.mockResolvedValue({
      note: 'One job is clearly closer to ready than the others.', best_fit: { jd_id: 'j1', role: 'Go dev', clear: true },
      jobs: [{ jd_id: 'j1', role: 'Go dev', company: 'A', readiness: { score: 80, verdict: 'Ready to apply', confidence: 'high', verified_share: 70 }, must_have_gaps: [], top_gaps: [], strengths: ['Go'] },
        { jd_id: 'j2', role: 'Rust dev', company: 'B', readiness: { score: 40, verdict: 'Early stage', confidence: 'low', verified_share: 5 }, must_have_gaps: ['Rust'], top_gaps: [{ skill: 'Rust', importance: 'must_have', kind: 'missing' }], strengths: [] }],
      shared_gaps: [{ skill: 'Kafka', jobs: 2, must_have_in: 1 }],
    });
    const user = userEvent.setup();
    const { container } = wrap(<CompareJobs />);
    expect(await screen.findByLabelText(/Go dev/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Still analysing/)).not.toBeInTheDocument();
    const run = screen.getByRole('button', { name: /^Compare/ });
    expect(run).toBeDisabled();
    await user.click(screen.getByLabelText(/Go dev/));
    await user.click(screen.getByLabelText(/Rust dev/));
    await user.click(screen.getByRole('button', { name: /Compare 2 jobs/ }));
    expect(product.compareJobs).toHaveBeenCalledWith(['j1', 'j2']);
    expect(await screen.findByText('Closest to ready')).toBeInTheDocument();
    expect(screen.getByText(/Must-have gaps: Rust/)).toBeInTheDocument();
    expect(screen.getByText(/needed by 2 jobs, must-have in 1/)).toBeInTheDocument();
    expect(await accessibilityViolations(container)).toEqual([]);
  });

  it('explains when there is nothing to compare', async () => {
    product.listJobDescriptions.mockResolvedValue([jds[0]]);
    wrap(<CompareJobs />);
    expect(await screen.findByText(/at least two analysed job descriptions/)).toBeInTheDocument();
  });
});

describe('a report opened with its private link', () => {
  it('shows the report without needing an account, and offers the PDF', async () => {
    product.getSharedReport.mockResolvedValue({ data: report, expires_at: '2026-11-20T00:00:00Z' });
    const { container } = wrap(<SharedReport />, '/shared/abc123', '/shared/:token');
    expect(await screen.findByRole('heading', { name: /Backend Engineer/ })).toBeInTheDocument();
    expect(screen.getByText('Nearly ready')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Download PDF/ })).toHaveAttribute('href', expect.stringContaining('/public/reports/abc123/pdf'));
    expect(screen.queryByText(/for Ada/)).not.toBeInTheDocument(); // no name unless the owner chose to show it
    expect(await accessibilityViolations(container)).toEqual([]);
  });

  it('says the link is not available when it is expired or withdrawn, without saying which', async () => {
    product.getSharedReport.mockRejectedValue(new Error('404'));
    const { container } = wrap(<SharedReport />, '/shared/zzz', '/shared/:token');
    expect(await screen.findByText('This link is not available')).toBeInTheDocument();
    expect(await accessibilityViolations(container)).toEqual([]);
  });
});

describe('sharing a report', () => {
  it('shows the new link once, can copy it, and withdraws links', async () => {
    product.listShares.mockResolvedValueOnce([]).mockResolvedValue([{ id: 's1', status: 'active', created_at: '2026-11-01', expires_at: '2026-11-15', views: 2, include_name: false }]);
    product.createShare.mockResolvedValue({ id: 's1', token: 'secret-token', path: '/shared/secret-token', expires_at: '2026-11-15' });
    product.revokeShare.mockResolvedValue({ revoked: true });
    const user = userEvent.setup(); // installs a test clipboard
    const { container } = wrap(<SharePanel reportId="r1" />);
    await user.click(screen.getByRole('button', { name: /Create link/ }));
    expect(product.createShare).toHaveBeenCalledWith({ report_id: 'r1', days: 14, include_name: false });
    const input = await screen.findByLabelText('Private link');
    expect(input.value).toBe(`${window.location.origin}/shared/secret-token`);
    expect(screen.getByText(/cannot be shown again/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Copy/ }));
    expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/shared/secret-token`);
    expect(await screen.findByText(/2 views/)).toBeInTheDocument();
    expect(await accessibilityViolations(container)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Withdraw' }));
    expect(product.revokeShare).toHaveBeenCalledWith('s1');
    await waitFor(() => expect(screen.queryByLabelText('Private link')).not.toBeInTheDocument());
  });
});

describe('resume feedback', () => {
  it('asks for a resume first when there is none', () => {
    product.listJobDescriptions.mockResolvedValue([]);
    wrap(<ResumeFeedback />);
    expect(screen.getByText(/Upload your resume first/)).toBeInTheDocument();
  });

  it('shows the checks, the missing skills and the rewrites, with the placeholder warning', async () => {
    localStorage.setItem('session', JSON.stringify({ resumeId: 'cv1', jdId: 'j1' }));
    product.listJobDescriptions.mockResolvedValue([{ id: 'j1', role_title: 'Go dev', status: 'ready' }]);
    product.getResumeFeedback.mockResolvedValue({
      score: 57, job_description_id: 'j1', quantified_share: 50,
      checks: [{ id: 'contact', ok: false, message: 'Add your phone number so recruiters can reach you.' }, { id: 'skills', ok: true, message: 'A clear skills list is present.' }],
      missing_keywords: [{ skill: 'Kafka', importance: 'must_have' }],
      coaching: { summary: 'Your strongest line shows a result.', rewrites: [{ original: 'Worked on billing', improved: 'Owned fixes for billing, cutting [N] defects', why: 'Starts with ownership' }], suggestions: ['Lead with outcomes'], dropped: 0 }, coaching_error: null,
    });
    const user = userEvent.setup();
    const { container } = wrap(<ResumeFeedback />);
    await user.click(await screen.findByRole('button', { name: /Review my resume/ }));
    expect(product.getResumeFeedback).toHaveBeenCalledWith({ resume_id: 'cv1', jd_id: 'j1' });
    expect(await screen.findByText(/Add your phone number/)).toBeInTheDocument();
    expect(screen.getByText(/Kafka/)).toBeInTheDocument();
    expect(screen.getByText(/Owned fixes for billing/)).toBeInTheDocument();
    expect(screen.getByText(/placeholder for a real figure/)).toBeInTheDocument();
    expect(screen.getByText(/Do not add skills you do not have/)).toBeInTheDocument();
    expect(await accessibilityViolations(container)).toEqual([]);
  });
});

describe('system design and coding pages', () => {
  it('the design list is accessible and starts a round', async () => {
    design.getProblems.mockResolvedValue([{ slug: 'url-shortener', title: 'Design a URL shortener', difficulty: 'easy', statement: 'Design a service like bit.ly.', scale: [] }]);
    design.listRounds.mockResolvedValue([{ id: 'd1', prompt_slug: 'url-shortener', difficulty: 'easy', status: 'evaluated', overall: 7.2, created_at: '2026-10-30' }]);
    design.startRound.mockResolvedValue({ id: 'd2' });
    design.getRound.mockReturnValue(new Promise(() => {})); // the page it navigates to loads forever: only the start matters here
    const user = userEvent.setup();
    const { container } = wrap(<DesignRound />, '/design', '/design/:id?');
    expect(await screen.findByText('Your rounds')).toBeInTheDocument();
    expect(screen.getByText('7.2/10')).toBeInTheDocument();
    expect(await accessibilityViolations(container)).toEqual([]);
    await user.click(screen.getByRole('button', { name: /Start this problem/ }));
    expect(design.startRound).toHaveBeenCalledWith({ problem: 'url-shortener' });
  });

  it('the coding list is accessible, hides Python until its runner exists, and recommends from the graph', async () => {
    coding.getCatalogue.mockResolvedValue({ python_available: false, problems: [{ id: 'p1', kind: 'sql', skill_name: 'sql', difficulty: 'easy', title: 'Duplicate emails', source: 'authored', my_attempts: 0, my_passed: false }] });
    coding.getRecommendations.mockResolvedValue({ recommendations: [{ problem_id: 'p1', title: 'Duplicate emails', kind: 'sql', difficulty: 'easy', skill: 'SQL', reason: 'must-have requirement with no evidence on your profile' }] });
    const { container } = wrap(<CodePractice />, '/practice/code', '/practice/code/:id?');
    expect(await screen.findByText('Recommended for you')).toBeInTheDocument();
    expect(await screen.findByText(/must-have requirement with no evidence/)).toBeInTheDocument();
    expect(screen.getByText(/Python runner has not been installed/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Python$/ })).not.toBeInTheDocument();
    expect(await accessibilityViolations(container)).toEqual([]);
    await settled();
  });
});
