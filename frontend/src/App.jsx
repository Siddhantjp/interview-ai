import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import Layout from './components/Layout';
import { ProtectedRoute, PublicOnlyRoute } from './components/RouteGuards';
const ResumeUpload = lazy(() => import('./pages/ResumeUpload'));
const Onboarding = lazy(() => import('./pages/Onboarding'));
const JobDescription = lazy(() => import('./pages/JobDescription'));
const ModeSelect = lazy(() => import('./pages/ModeSelect'));
const SkillTest = lazy(() => import('./pages/SkillTest'));
const MockInterview = lazy(() => import('./pages/MockInterview'));
const Report = lazy(() => import('./pages/Report'));
const CodePractice = lazy(() => import('./pages/CodePractice'));
const DesignRound = lazy(() => import('./pages/DesignRound'));
const Progress = lazy(() => import('./pages/Progress'));
const CompareJobs = lazy(() => import('./pages/CompareJobs'));
const ResumeFeedback = lazy(() => import('./pages/ResumeFeedback'));
const SharedReport = lazy(() => import('./pages/SharedReport'));
const GuidePage = lazy(() => import('./pages/GuidePage'));
const Account = lazy(() => import('./pages/Account'));
import Login from './pages/auth/Login';
import Register from './pages/auth/Register';
import ForgotPassword from './pages/auth/ForgotPassword';
import ResetPassword from './pages/auth/ResetPassword';
import VerifyEmail from './pages/auth/VerifyEmail';

/** While a screen's code loads: a quiet scanning line, never a spinner in the middle of nothing. */
function RouteFallback() {
  return (
    <div
      className="flex min-h-[50vh] items-center justify-center"
      role="status"
      aria-label="Loading"
    >
      <div className="relative h-[2px] w-40 overflow-hidden rounded-full bg-white/10">
        <div className="absolute inset-y-0 left-0 w-1/3 animate-scan rounded-full bg-gradient-to-r from-transparent via-volt-400 to-transparent" />
      </div>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Layout>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            {/* Public */}
            <Route element={<PublicOnlyRoute />}>
              <Route path="/login" element={<Login />} />
              <Route path="/register" element={<Register />} />
              <Route path="/forgot-password" element={<ForgotPassword />} />
            </Route>
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/shared/:token" element={<SharedReport />} />
            <Route path="/guides/:slug" element={<GuidePage />} />
            <Route path="/verify-email" element={<VerifyEmail />} />

            {/* Signed-in only */}
            <Route element={<ProtectedRoute />}>
              <Route path="/" element={<ResumeUpload />} />
              <Route path="/onboarding" element={<Onboarding />} />
              <Route path="/job" element={<JobDescription />} />
              <Route path="/mode" element={<ModeSelect />} />
              <Route path="/test" element={<SkillTest />} />
              <Route path="/interview" element={<MockInterview />} />
              <Route path="/practice/code/:id?" element={<CodePractice />} />
              <Route path="/design/:id?" element={<DesignRound />} />
              <Route path="/progress" element={<Progress />} />
              <Route path="/compare" element={<CompareJobs />} />
              <Route path="/resume-feedback" element={<ResumeFeedback />} />
              <Route path="/report/:id?" element={<Report />} />
              <Route path="/account" element={<Account />} />
            </Route>

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </Layout>
    </BrowserRouter>
  );
}
