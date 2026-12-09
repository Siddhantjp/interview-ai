import { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import { ArrowRight, ClipboardPaste, Link2, Upload, X, FileSearch } from 'lucide-react';
import { submitJobDescription, uploadJobDescriptionFile } from '../api/jobDescriptionApi';
import { watchJob } from '../api/jobsApi';
import { useSession } from '../context/SessionContext';
import { Page, Section, Segmented, Working, ErrorNote } from '../ui/page';
import { EASE_OUT, Odometer, InView, useReducedMotion } from '../ui/motion';

const MIN_JD_LENGTH = 50;

const STATE = {
  IDLE: 'idle',
  PARSING: 'parsing',
  ANALYZING: 'analyzing',
  SUCCESS: 'success',
  ERROR: 'error',
};

export default function JobDescription() {
  const navigate = useNavigate();
  const { session, setSession } = useSession();

  const [mode, setMode] = useState('paste'); // 'paste' | 'url' | 'file'
  const [jdUrl, setJdUrl] = useState('');
  const [jdFile, setJdFile] = useState(null);
  const fileInputRef = useRef(null);
  const abortRef = useRef(null);
  const [jdText, setJdText] = useState('');
  const [roleTitle, setRoleTitle] = useState('');
  const [company, setCompany] = useState('');
  const [validationError, setValidationError] = useState(null);
  const [pageState, setPageState] = useState(STATE.IDLE);
  const [errorMessage, setErrorMessage] = useState(null);
  const [jdData, setJdData] = useState(null);
  const [gapReport, setGapReport] = useState(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const inputReady =
    mode === 'paste' ? jdText.trim().length >= MIN_JD_LENGTH : mode === 'url' ? jdUrl.trim().length > 8 : Boolean(jdFile);

  const validate = () => {
    if (mode === 'paste' && jdText.trim().length < MIN_JD_LENGTH) {
      setValidationError(`Job description must be at least ${MIN_JD_LENGTH} characters.`);
      return false;
    }
    if (mode === 'url' && !/^https?:\/\/\S+$/i.test(jdUrl.trim())) {
      setValidationError('Enter a full link starting with http:// or https://');
      return false;
    }
    if (mode === 'file' && !jdFile) {
      setValidationError('Choose a PDF, DOCX or TXT file.');
      return false;
    }
    setValidationError(null);
    return true;
  };

  const pickFile = (f) => {
    if (!f) return;
    if (!/\.(pdf|docx|txt)$/i.test(f.name)) return setValidationError('Only PDF, DOCX or TXT files are supported.');
    if (f.size > 5 * 1024 * 1024) return setValidationError('File exceeds the 5MB limit.');
    setValidationError(null);
    setJdFile(f);
  };

  const handleSubmit = async () => {
    if (!validate()) return;

    setPageState(STATE.PARSING);
    setErrorMessage(null);
    abortRef.current?.abort();
    abortRef.current = new AbortController();

    try {
      // The server uses your active resume if no resume_id is sent.
      const meta = {
        ...(session?.resumeId && { resume_id: session.resumeId }),
        ...(roleTitle.trim() && { role_title: roleTitle.trim() }),
        ...(company.trim() && { company: company.trim() }),
      };
      let accepted;
      if (mode === 'file') {
        const form = new FormData();
        form.append('file', jdFile);
        Object.entries(meta).forEach(([k, v]) => form.append(k, v));
        accepted = (await uploadJobDescriptionFile(form)).data;
      } else {
        const body = mode === 'url' ? { url: jdUrl.trim() } : { raw_text: jdText.trim() };
        accepted = (await submitJobDescription({ ...meta, ...body })).data;
      }

      // Background job: fetch (URL) -> analyse requirements -> match against your profile
      const job = await watchJob(
        accepted.job_id,
        (j) => setPageState(j.stage === 'matching' ? STATE.ANALYZING : STATE.PARSING),
        abortRef.current.signal
      );

      setJdData(job.result.structured_data);
      setGapReport(job.result.report);
      setSession((prev) => ({ ...(prev || {}), jdId: job.result.jd_id }));
      setPageState(STATE.SUCCESS);
    } catch (err) {
      if (err.name === 'AbortError') return;
      setErrorMessage(err.message || 'Something went wrong. Please try again.');
      setPageState(STATE.ERROR);
    }
  };

  const isParsing = pageState === STATE.PARSING;
  const isAnalyzing = pageState === STATE.ANALYZING;
  const isLoading = isParsing || isAnalyzing;
  const isSuccess = pageState === STATE.SUCCESS;
  const isError = pageState === STATE.ERROR;

  if (isSuccess && gapReport && jdData) {
    return <GapReport jdData={jdData} gapReport={gapReport} onContinue={() => navigate('/onboarding')} />;
  }

  const fill = Math.min(1, jdText.trim().length / MIN_JD_LENGTH);

  return (
    <Page
      index="01"
      section="Prepare"
      title="Name the job|you *want.*"
      lede="Paste the posting. We extract what the role requires and show exactly where your profile already meets it, and where it does not."
    >
      {isError && <ErrorNote className="mb-6">{errorMessage}</ErrorNote>}

      {isLoading ? (
        <Working
          title={isParsing ? 'Reading the role' : 'Matching you to it'}
          detail={isParsing ? 'Extracting required skills and responsibilities.' : 'Comparing the role with your knowledge graph.'}
        />
      ) : (
        <div className="grid gap-10 lg:grid-cols-12 lg:gap-8">
          <div className="space-y-8 lg:col-span-4">
            <div>
              <label htmlFor="jd-role" className="label mb-2 block">
                Role title · optional
              </label>
              <input
                id="jd-role"
                type="text"
                value={roleTitle}
                onChange={(e) => setRoleTitle(e.target.value)}
                placeholder="e.g. Frontend Engineer"
                className="w-full border-0 border-b border-white/15 bg-transparent px-0 py-3 font-display text-2xl font-medium text-white placeholder-ink-600 transition-colors focus:border-volt-400 focus:outline-none focus:ring-0"
              />
            </div>
            <div>
              <label htmlFor="jd-company" className="label mb-2 block">
                Company · optional
              </label>
              <input
                id="jd-company"
                type="text"
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                placeholder="e.g. Stripe"
                className="w-full border-0 border-b border-white/15 bg-transparent px-0 py-3 font-display text-2xl font-medium text-white placeholder-ink-600 transition-colors focus:border-volt-400 focus:outline-none focus:ring-0"
              />
            </div>
            <div>
              <p className="label mb-3">Source</p>
              <Segmented
                id="jd-source"
                label="Where the job description comes from"
                value={mode}
                onChange={(m) => {
                  setMode(m);
                  setValidationError(null);
                }}
                options={[
                  { value: 'paste', label: <><ClipboardPaste className="h-3.5 w-3.5" /> Paste</> },
                  { value: 'url', label: <><Link2 className="h-3.5 w-3.5" /> Link</> },
                  { value: 'file', label: <><Upload className="h-3.5 w-3.5" /> File</> },
                ]}
              />
            </div>
          </div>

          <div className="lg:col-span-8">
            {mode === 'paste' && (
              <div className="relative">
                <textarea
                  value={jdText}
                  onChange={(e) => {
                    setJdText(e.target.value);
                    if (validationError) setValidationError(null);
                  }}
                  rows={12}
                  maxLength={30000}
                  placeholder="Paste the full job description here..."
                  aria-label="Job description"
                  className="input min-h-[340px] resize-y rounded-[24px] p-6 text-[15px] leading-relaxed"
                />
                <div className="mt-3 flex items-center gap-4">
                  <div className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
                    <motion.div className={`h-full rounded-full ${fill >= 1 ? 'bg-volt-400' : 'bg-ink-400'}`} animate={{ width: `${fill * 100}%` }} transition={{ duration: 0.3, ease: EASE_OUT }} />
                  </div>
                  <p className="font-mono text-[11px] text-ink-400 tabular">
                    {jdText.length} chars {jdText.length < MIN_JD_LENGTH ? `(${MIN_JD_LENGTH - jdText.length} more needed)` : '✓'}
                  </p>
                </div>
              </div>
            )}

            {mode === 'url' && (
              <div>
                <input
                  type="url"
                  value={jdUrl}
                  onChange={(e) => {
                    setJdUrl(e.target.value);
                    if (validationError) setValidationError(null);
                  }}
                  placeholder="https://company.com/careers/backend-engineer"
                  aria-label="Job posting link"
                  className="w-full border-0 border-b border-white/15 bg-transparent px-0 py-4 font-display text-[clamp(1.25rem,2.4vw,2rem)] text-white placeholder-ink-600 focus:border-volt-400 focus:outline-none focus:ring-0"
                />
                <p className="mt-4 max-w-xl text-sm text-ink-400">
                  Works with public job pages. Sites that need sign-in or load content with JavaScript (like LinkedIn) cannot be read, so paste the text instead.
                </p>
              </div>
            )}

            {mode === 'file' && (
              <div>
                {jdFile ? (
                  <div className="panel flex items-center justify-between gap-4 px-5 py-4">
                    <span className="truncate text-[15px] text-ink-100">{jdFile.name}</span>
                    <button
                      onClick={() => {
                        setJdFile(null);
                        if (fileInputRef.current) fileInputRef.current.value = '';
                      }}
                      className="grid h-8 w-8 place-items-center rounded-full text-ink-300 hover:bg-white/5 hover:text-white"
                      aria-label="Remove file"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      pickFile(e.dataTransfer.files?.[0]);
                    }}
                    data-cursor="Choose"
                    className="grid min-h-[240px] w-full place-items-center rounded-[24px] border-2 border-dashed border-white/15 px-6 text-center transition-colors hover:border-volt-400/60"
                  >
                    <span>
                      <span className="display-sm block">Drop a PDF, DOCX or TXT</span>
                      <span className="mt-2 block font-mono text-[11px] text-ink-400">or click to choose · up to 5 MB</span>
                    </span>
                  </button>
                )}
                <input ref={fileInputRef} type="file" accept=".pdf,.docx,.txt" className="hidden" aria-label="Choose a job description file" onChange={(e) => pickFile(e.target.files?.[0])} />
              </div>
            )}

            {validationError && (
              <p className="mt-3 text-sm text-ember-300" role="alert">
                {validationError}
              </p>
            )}

            <div className="mt-8 flex justify-end">
              <button onClick={handleSubmit} disabled={!inputReady} className="btn-primary px-8 py-4 text-[15px]" data-cursor="Analyse">
                <FileSearch className="h-4 w-4" />
                Analyze Job Description
              </button>
            </div>
          </div>
        </div>
      )}
    </Page>
  );
}

// ── The gap report ────────────────────────────────────────────────────────────

const TONE = {
  matched: { chip: 'border-volt-400/30 bg-volt-400/[0.07] text-volt-200', dot: 'bg-volt-400', bar: '#BFCE63' },
  must_missing: { chip: 'border-ember-400/30 bg-ember-400/[0.08] text-ember-200', dot: 'bg-ember-400', bar: '#E27D5B' },
  nice_missing: { chip: 'border-gold-400/30 bg-gold-400/[0.07] text-gold-200', dot: 'bg-gold-400', bar: '#DDAE58' },
  extra: { chip: 'border-white/10 bg-white/[0.04] text-ink-300', dot: 'bg-ink-400', bar: '#57554F' },
};

/**
 * The role as a strip of segments, one per requirement, lit in sequence: you see the shape of the
 * match before you read a single word.
 */
function RoleStrip({ matched, must, nice }) {
  const reduce = useReducedMotion();
  const segs = [...matched.map((s) => ({ ...s, v: 'matched' })), ...must.map((s) => ({ ...s, v: 'must_missing' })), ...nice.map((s) => ({ ...s, v: 'nice_missing' }))];
  if (!segs.length) return null;
  return (
    <div className="flex h-16 items-end gap-[3px]" role="img" aria-label={`${matched.length} requirements matched, ${must.length} must-have gaps, ${nice.length} nice-to-have gaps`}>
      {segs.map((s, i) => (
        <motion.span
          key={`${s.name}-${i}`}
          title={s.name}
          className="flex-1 rounded-[3px]"
          style={{ background: TONE[s.v].bar, transformOrigin: 'bottom' }}
          initial={reduce ? false : { scaleY: 0, opacity: 0 }}
          animate={{ scaleY: s.v === 'matched' ? 1 : s.v === 'must_missing' ? 0.62 : 0.4, opacity: 1 }}
          transition={{ type: 'spring', stiffness: 260, damping: 18, delay: 0.4 + i * 0.035 }}
        />
      ))}
    </div>
  );
}

function GapReport({ jdData, gapReport, onContinue }) {
  const { matched_skills, missing_skills, extra_skills, match_percentage, must_have_match_percentage, summary } = gapReport;
  const mustHaveMissing = missing_skills.filter((s) => s.importance === 'must_have');
  const niceToHaveMissing = missing_skills.filter((s) => s.importance === 'nice_to_have');
  const tone = match_percentage >= 75 ? 'text-volt-400' : match_percentage >= 50 ? 'text-gold-400' : 'text-ember-400';

  return (
    <Page
      index="01"
      section="Prepare"
      meta={jdData.company || null}
      title={`${jdData.role_title || 'This role'}`}
      titleClassName="display-lg"
      lede={`${summary.matched_count} of ${summary.total_required} required skills matched. Gaps are not failures: they are where the questions will go.`}
      aside={
        <button onClick={onContinue} className="btn-primary px-7 py-4" data-cursor="Next">
          Continue to Onboarding <ArrowRight className="h-4 w-4" />
        </button>
      }
    >
      <Section n="01" label="Match" note="Overall, and for the must-have requirements alone.">
        <div className="grid items-end gap-10 md:grid-cols-12">
          <div className="md:col-span-5">
            <p className={`font-display text-[clamp(5rem,13vw,11rem)] font-semibold leading-[0.8] tracking-[-0.05em] ${tone}`}>
              <Odometer value={match_percentage} />
              <span className="text-[0.4em] tracking-normal">%</span>
            </p>
            <p className="label mt-4">overall match</p>
          </div>
          <div className="md:col-span-7">
            <RoleStrip matched={matched_skills} must={mustHaveMissing} nice={niceToHaveMissing} />
            <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 font-mono text-[11px] text-ink-400">
              <span>
                <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-volt-400" />
                have · {matched_skills.length}
              </span>
              <span>
                <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-ember-400" />
                must-have gap · {mustHaveMissing.length}
              </span>
              <span>
                <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-gold-400" />
                nice-to-have gap · {niceToHaveMissing.length}
              </span>
              {must_have_match_percentage !== match_percentage && <span className="text-ink-200">Must-have skills: {must_have_match_percentage}% matched</span>}
            </div>
          </div>
        </div>
      </Section>
      {matched_skills.length > 0 && <SkillGroup n="02" title="Skills you have" skills={matched_skills} variant="matched" />}
      {mustHaveMissing.length > 0 && <SkillGroup n="03" title="Must-have gaps" skills={mustHaveMissing} variant="must_missing" note="The role cannot do without these. Expect most questions here." />}
      {niceToHaveMissing.length > 0 && <SkillGroup n="04" title="Nice-to-have gaps" skills={niceToHaveMissing} variant="nice_missing" />}
      {extra_skills.length > 0 && <SkillGroup n="05" title={`Additional skills (+${extra_skills.length})`} skills={extra_skills} variant="extra" note="On your resume, not asked for by this role." />}
    </Page>
  );
}

function SkillGroup({ n, title, skills, variant, note }) {
  const t = TONE[variant];
  return (
    <Section n={n} label={title} note={note}>
      <ul className="flex flex-wrap gap-2.5">
        {skills.map((s, i) => (
          <InView as="li" key={s.name} y={14} delay={Math.min(i, 24) * 0.025}>
            <span
              title={s.status ? `${s.status.replace(/_/g, ' ')}${s.mastery != null ? ` · ${s.mastery}/10` : ''}` : undefined}
              className={`inline-flex items-center gap-2 rounded-full border px-4 py-2 text-[15px] ${t.chip}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${t.dot}`} aria-hidden="true" />
              {s.name}
            </span>
          </InView>
        ))}
      </ul>
    </Section>
  );
}
