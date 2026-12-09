// Automated accessibility audit of the existing screens (axe-core in jsdom). This catches missing labels, roles,
// names, landmarks and nested controls. It cannot judge colour contrast, focus order, or screen reader
// speech: those still need a person with a browser and assistive technology.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SessionProvider } from '../src/context/SessionContext';
import { AuthProvider } from '../src/context/AuthContext';
import { accessibilityViolations } from './setup';

vi.mock('../src/api/authApi');
vi.mock('../src/api/axiosInstance', () => ({ default: { get: vi.fn(), post: vi.fn() }, refreshSession: vi.fn(async () => { throw new Error('signed out'); }), baseURL: 'http://x/api' }));
vi.mock('../src/api/resumeApi');
vi.mock('../src/api/jobDescriptionApi');
vi.mock('../src/api/jobsApi');
vi.mock('../src/api/onboardingApi');
vi.mock('../src/api/testApi');
vi.mock('../src/api/interviewApi');
vi.mock('../src/api/reportApi');

import * as onboarding from '../src/api/onboardingApi';
import * as testApi from '../src/api/testApi';
import * as reportApi from '../src/api/reportApi';
import * as resume from '../src/api/resumeApi';
import Login from '../src/pages/auth/Login';
import Register from '../src/pages/auth/Register';
import ForgotPassword from '../src/pages/auth/ForgotPassword';
import ResumeUpload from '../src/pages/ResumeUpload';
import JobDescription from '../src/pages/JobDescription';
import ModeSelect from '../src/pages/ModeSelect';
import Onboarding from '../src/pages/Onboarding';
import MockInterview from '../src/pages/MockInterview';
import SkillTest from '../src/pages/SkillTest';
import Report from '../src/pages/Report';

const wrap = (ui, path = '/') =>
  render(<SessionProvider><AuthProvider><MemoryRouter initialEntries={[path]}><Routes><Route path="*" element={ui} /></Routes></MemoryRouter></AuthProvider></SessionProvider>);
const flush = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('session', JSON.stringify({ resumeId: 'cv1', jdId: 'j1' }));
  // The shapes each page expects from its API client (data already unwrapped, except where a page reads response.data).
  testApi.getModes.mockResolvedValue([{ id: 'quiz', label: 'Quick quiz', description: 'Short.', count: { min: 3, default: 5, max: 10 }, feedback: 'instant' }, { id: 'review', label: 'Review', description: 'Missed questions.', count: { min: 3, default: 5, max: 10 }, feedback: 'instant' }]);
  testApi.getReviewSummary.mockResolvedValue({ scheduled: 2, due: 1, next_due_at: null, by_skill: [] });
  testApi.startPrepare.mockResolvedValue({ status: 'running', progress: 40 });
  testApi.getPrepareStatus.mockResolvedValue({ status: 'running', progress: 40 });
  onboarding.getOnboarding.mockResolvedValue({ profile: { onboarding_status: 'in_progress' }, skills_to_rate: [{ name: 'go', display: 'Go', rating: null }], followups: [], status: 'in_progress', options: { self_levels: ['student', 'junior', 'mid', 'senior', 'lead'], learning_styles: ['reading', 'practice', 'video', 'mixed'] } });
  resume.getActiveResume.mockResolvedValue({ data: { data: null } });
  reportApi.listReports.mockResolvedValue([{ id: 'r1', role_title: 'Backend Engineer', readiness: 70, created_at: '2026-10-30' }]);
});

const screens = [
  ['sign in', () => <Login />],
  ['create account', () => <Register />],
  ['forgot password', () => <ForgotPassword />],
  ['resume upload', () => <ResumeUpload />],
  ['job description', () => <JobDescription />],
  ['mode select', () => <ModeSelect />],
  ['onboarding', () => <Onboarding />],
  ['mock interview setup', () => <MockInterview />],
  ['skill test setup', () => <SkillTest />],
  ['report start', () => <Report />],
];

describe('accessibility audit of the existing screens', () => {
  for (const [name, make] of screens) {
    it(`${name}: no automatically detectable violations`, async () => {
      let container;
      try {
        ({ container } = wrap(make()));
        await flush();
      } catch (err) {
        throw new Error(`could not render "${name}" in the test environment: ${err.message}`);
      }
      expect(container.innerHTML.length).toBeGreaterThan(100);
      expect(await accessibilityViolations(container)).toEqual([]);
    });
  }

  it('every form field on the sign-in screen has a visible label', async () => {
    wrap(<Login />);
    await flush();
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/password/i)).toBeInTheDocument();
  });
});
