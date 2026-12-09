import { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, FileText, RefreshCw, UploadCloud, X } from 'lucide-react';
import { uploadResume, reprocessResume, getStructuredResume, getActiveResume } from '../api/resumeApi';
import { watchJob } from '../api/jobsApi';
import { useSession } from '../context/SessionContext';
import { Page, Section, Stat, Working, Spinner, ErrorNote } from '../ui/page';
import { DotField } from '../ui/fx';
import { EASE_OUT, InView, useReducedMotion } from '../ui/motion';

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB
const ACCEPTED_EXT = /\.(pdf|docx)$/i;

// Upload page states
const STATE = {
  IDLE: 'idle',
  UPLOADING: 'uploading',
  EXTRACTING: 'extracting',
  BUILDING_GRAPH: 'building_graph',
  SUCCESS: 'success',
  UPLOAD_ERROR: 'upload_error',
  EXTRACT_ERROR: 'extract_error',
};

export default function ResumeUpload() {
  const navigate = useNavigate();
  const { setSession } = useSession();

  const [file, setFile] = useState(null);
  const [validationError, setValidationError] = useState(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [pageState, setPageState] = useState(STATE.IDLE);
  const [errorMessage, setErrorMessage] = useState(null);
  const [structuredData, setStructuredData] = useState(null);
  const [resumeId, setResumeId] = useState(null);
  const [stage, setStage] = useState(null);
  const [restoring, setRestoring] = useState(true);

  const fileInputRef = useRef(null);
  const abortRef = useRef(null);

  // Returning user: show the profile that's already built instead of asking to upload again.
  useEffect(() => {
    let cancelled = false;
    getActiveResume()
      .then(({ data }) => {
        if (cancelled || !data?.data) return;
        const r = data.data;
        setResumeId(r.id);
        setStructuredData(r.structured_data);
        setSession((prev) => ({ ...(prev || {}), resumeId: r.id }));
        setPageState(STATE.SUCCESS);
      })
      .catch(() => {})
      .finally(() => !cancelled && setRestoring(false));
    return () => {
      cancelled = true;
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Validation ──────────────────────────────────────────────────────────────
  const validateFile = (selectedFile) => {
    setValidationError(null);
    if (!selectedFile) return false;
    if (!ACCEPTED_EXT.test(selectedFile.name)) {
      setValidationError('Only PDF or DOCX files are supported.');
      return false;
    }
    if (selectedFile.size > MAX_FILE_SIZE) {
      setValidationError(`File exceeds 5MB limit (${(selectedFile.size / 1024 / 1024).toFixed(2)} MB)`);
      return false;
    }
    return true;
  };

  const handleFileChange = (e) => {
    const f = e.target.files?.[0];
    if (validateFile(f)) setFile(f);
    else { setFile(null); if (fileInputRef.current) fileInputRef.current.value = ''; }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files?.[0];
    if (validateFile(f)) setFile(f);
  };

  const clearFile = () => {
    setFile(null); setValidationError(null); setUploadProgress(0);
    setPageState(STATE.IDLE); setErrorMessage(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // ── Upload + background processing flow ─────────────────────────────────────
  // The server processes the resume as a background job (read → analyse → graph);
  // we follow its live progress and then load the result.
  const follow = async (jobId, id) => {
    setPageState(STATE.EXTRACTING);
    setStage('reading');
    abortRef.current?.abort();
    abortRef.current = new AbortController();

    try {
      if (jobId) {
        await watchJob(
          jobId,
          (job) => {
            setStage(job.stage);
            setPageState(job.stage === 'graph' ? STATE.BUILDING_GRAPH : STATE.EXTRACTING);
          },
          abortRef.current.signal
        );
      }
      const { data } = await getStructuredResume(id);
      setStructuredData(data.data.structured_data);
      setSession((prev) => ({ ...(prev || {}), resumeId: id }));
      setPageState(STATE.SUCCESS);
    } catch (err) {
      if (err.name === 'AbortError') return;
      setErrorMessage(err.message || 'Resume analysis failed. Please try again.');
      setPageState(STATE.EXTRACT_ERROR);
    }
  };

  const handleUpload = async () => {
    if (!file) return;
    setPageState(STATE.UPLOADING);
    setErrorMessage(null);
    setUploadProgress(0);

    const formData = new FormData();
    formData.append('resume', file);

    let uploaded;
    try {
      const { data } = await uploadResume(formData, (e) => {
        if (e.total) setUploadProgress(Math.round((e.loaded * 100) / e.total));
      });
      uploaded = data;
    } catch (err) {
      setErrorMessage(err.message || 'Upload failed. Please try again.');
      setPageState(STATE.UPLOAD_ERROR);
      return;
    }
    setResumeId(uploaded.resume_id);
    await follow(uploaded.job_id, uploaded.resume_id);
  };

  const handleRetry = async () => {
    setErrorMessage(null);
    try {
      const { data } = await reprocessResume(resumeId);
      await follow(data.job_id, resumeId);
    } catch (err) {
      setErrorMessage(err.message || 'Could not restart processing.');
      setPageState(STATE.EXTRACT_ERROR);
    }
  };

  const startOver = () => {
    abortRef.current?.abort();
    setStructuredData(null);
    clearFile();
  };

  // ── Render ──────────────────────────────────────────────────────────────────
  const isUploading = pageState === STATE.UPLOADING;
  const isExtracting = pageState === STATE.EXTRACTING;
  const isBuildingGraph = pageState === STATE.BUILDING_GRAPH;
  const isSuccess = pageState === STATE.SUCCESS;
  const isError = pageState === STATE.UPLOAD_ERROR || pageState === STATE.EXTRACT_ERROR;

  if (restoring) return <Spinner label="Loading your profile" />;

  const fileInput = (
    <input
      type="file"
      ref={fileInputRef}
      aria-label="Choose your resume file (PDF or DOCX)"
      onChange={handleFileChange}
      accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      className="hidden"
    />
  );

  if (isSuccess && structuredData) {
    return <Profile data={structuredData} onContinue={() => navigate('/job')} onStartOver={startOver} />;
  }

  return (
    <Page
      index="01"
      section="Prepare"
      title="Upload your|*resume.*"
      lede="PDF or DOCX. We read it, pull out your skills, roles and projects, and build the knowledge graph every question is chosen from."
    >
      {isError && <ErrorNote className="mb-6">{errorMessage}</ErrorNote>}
      {validationError && <ErrorNote className="mb-6">{validationError}</ErrorNote>}

      {isUploading && <Working title="Uploading" progress={uploadProgress} detail={file?.name} />}
      {isExtracting && (
        <Working
          title={stage === 'reading' ? 'Reading your resume' : 'Analysing your resume'}
          detail={stage === 'reading' ? 'Extracting text from your document.' : 'Extracting skills, experience and projects.'}
        />
      )}
      {isBuildingGraph && <Working title="Building your graph" detail="Mapping skills, roles and projects into your profile." />}

      {!file && !isUploading && !isExtracting && !isBuildingGraph && <DropZone onPick={() => fileInputRef.current?.click()} onDrop={handleDrop} />}

      {file && !isUploading && !isExtracting && !isBuildingGraph && (
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: EASE_OUT }}
          className="panel flex flex-col gap-8 p-6 sm:p-10 lg:flex-row lg:items-center lg:justify-between"
        >
          <div className="flex min-w-0 items-center gap-5">
            <span className="grid h-16 w-14 shrink-0 place-items-center rounded-lg border border-white/15 bg-white/[0.04]">
              <FileText className="h-6 w-6 text-volt-400" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="display-sm truncate" title={file.name}>
                {file.name}
              </p>
              <p className="mt-1 font-mono text-[11px] text-ink-400">{(file.size / 1024 / 1024).toFixed(2)} MB · ready</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <button onClick={clearFile} className="btn-ghost" aria-label="Remove this file">
              <X className="h-4 w-4" /> Remove
            </button>
            {pageState === STATE.EXTRACT_ERROR ? (
              <button onClick={handleRetry} className="btn-primary px-7 py-3.5">
                <RefreshCw className="h-4 w-4" /> Retry Analysis
              </button>
            ) : (
              <button onClick={handleUpload} className="btn-primary px-7 py-3.5" data-cursor="Upload">
                <UploadCloud className="h-4 w-4" /> Upload Resume
              </button>
            )}
          </div>
        </motion.div>
      )}
      {fileInput}
    </Page>
  );
}

/**
 * The drop zone is the whole stage: a field of dots under the pointer, a statement in giant type, and
 * when a file is dragged over it the stage inhales and says what to do next.
 */
function DropZone({ onPick, onDrop }) {
  const [over, setOver] = useState(false);
  const reduce = useReducedMotion();
  return (
    <motion.div
      role="button"
      tabIndex={0}
      data-cursor="Choose"
      onClick={onPick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPick();
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        onDrop(e);
      }}
      animate={{ scale: over && !reduce ? 1.015 : 1 }}
      transition={{ type: 'spring', stiffness: 300, damping: 24 }}
      className={`group relative flex min-h-[46vh] cursor-pointer flex-col justify-between overflow-hidden rounded-[32px] border-2 border-dashed p-6 transition-colors duration-300 sm:p-10 ${
        over ? 'border-volt-400 bg-volt-400/[0.06]' : 'border-white/15 hover:border-white/30'
      }`}
    >
      <div className="absolute inset-0 opacity-70 [mask-image:radial-gradient(ellipse_at_center,black_10%,transparent_70%)]">
        <DotField cell={14} />
      </div>
      <div className="relative flex items-center justify-between">
        <span className="label">PDF · DOCX · up to 5 MB</span>
        <span className="grid h-12 w-12 place-items-center rounded-full bg-volt-400 text-ink-950 transition-transform duration-500 ease-out group-hover:rotate-90">
          <UploadCloud className="h-5 w-5" aria-hidden="true" />
        </span>
      </div>
      <div className="relative">
        <AnimatePresence mode="wait" initial={false}>
          <motion.p
            key={over ? 'over' : 'idle'}
            initial={{ y: 40, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: -40, opacity: 0 }}
            transition={{ duration: 0.35, ease: EASE_OUT }}
            className={`font-display text-[clamp(2.6rem,7vw,7rem)] font-semibold leading-[0.9] tracking-[-0.03em] ${over ? 'text-volt-400' : 'text-white'}`}
          >
            {over ? 'Let go.' : (
              <>
                Drop it here<span className="text-ink-500">,</span>
                <br />
                <span className="outline-text">or click to choose.</span>
              </>
            )}
          </motion.p>
        </AnimatePresence>
      </div>
    </motion.div>
  );
}

/** The built profile: a person, measured. */
function Profile({ data, onContinue, onStartOver }) {
  const skills = data.skills || [];
  const name = data.personal_info?.name;
  return (
    <Page
      index="01"
      section="Prepare"
      title={name ? `${name.split(' ')[0]},|*profiled.*` : 'Profile|*built.*'}
      lede="Your resume is analysed and your knowledge graph is up to date. Everything below is a claim until a question proves it."
      aside={
        <div className="flex flex-wrap gap-3">
          <button onClick={onContinue} className="btn-primary px-7 py-3.5" data-cursor="Next">
            Continue: add a job description <ArrowRight className="h-4 w-4" />
          </button>
          <button onClick={onStartOver} className="btn-ghost px-6 py-3.5">
            Upload a different resume
          </button>
        </div>
      }
    >
      <Section n="01" label="Readings" note={name ? `Resume of ${name}` : undefined}>
        <div className="grid grid-cols-2 gap-x-6 gap-y-10 md:grid-cols-4">
          <Stat label="Skills" value={skills.length} />
          <Stat label="Roles" value={data.experience?.length ?? 0} />
          <Stat label="Projects" value={data.projects?.length ?? 0} />
          <Stat label="Years" value={data.total_years_experience ?? '—'} unit={data.total_years_experience != null ? 'approx.' : undefined} />
        </div>
      </Section>
      {skills.length > 0 && (
        <Section n="02" label="Claimed skills" note="Gold means claimed: the graph has your word for it, not yet your answers.">
          <ul className="flex flex-wrap gap-2.5">
            {skills.map((s, i) => (
              <motion.li
                key={s.name}
                initial={{ opacity: 0, scale: 0.4, rotate: (i % 2 ? 1 : -1) * 12, y: 20 }}
                whileInView={{ opacity: 1, scale: 1, rotate: 0, y: 0 }}
                viewport={{ once: true }}
                transition={{ type: 'spring', stiffness: 380, damping: 20, delay: Math.min(i, 30) * 0.03 }}
                whileHover={{ y: -4, rotate: i % 2 ? 2 : -2 }}
                className="inline-flex items-center gap-2 rounded-full border border-gold-400/30 bg-gold-400/[0.07] px-4 py-2 text-[15px] text-gold-100"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-gold-400" aria-hidden="true" />
                {s.name}
              </motion.li>
            ))}
          </ul>
        </Section>
      )}
      {data.experience?.length > 0 && (
        <Section n="03" label="Experience">
          <ol className="border-t hairline">
            {data.experience.map((x, i) => (
              <InView key={i} as="li" delay={i * 0.05} className="grid gap-2 border-b hairline py-5 sm:grid-cols-12">
                <span className="font-mono text-[11px] text-ink-400 sm:col-span-3">{x.duration || '—'}</span>
                <span className="sm:col-span-9">
                  <span className="display-sm block">{x.role || x.title || 'Role'}</span>
                  {x.company && <span className="text-sm text-ink-400">{x.company}</span>}
                </span>
              </InView>
            ))}
          </ol>
        </Section>
      )}
    </Page>
  );
}
