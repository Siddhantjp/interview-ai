'use strict';

/**
 * Registry of background job handlers. Each handler receives the queue payload
 * ({ jobId }) and runs inside the tracked-job runner, which persists status,
 * stage and progress for the UI. Every stage is idempotent: a retried job skips
 * work that already succeeded.
 */

const { registerHandler } = require('../lib/queue');
const jobsSvc = require('../services/jobs');
const storage = require('../lib/storage');
const resumeModel = require('../models/resume');
const jdModel = require('../models/jobDescription');
const { extractText } = require('../services/documentText.service');
const resumeExtraction = require('../services/resumeExtraction.service');
const jdExtraction = require('../services/jdExtraction.service');
const knowledgeGraph = require('../services/knowledgeGraph.service');
const gapAnalysis = require('../services/gapAnalysis.service');
const { textFromUrl } = require('../services/jdSource.service');
const { notFound, unprocessable } = require('../lib/errors');
const prewarm = require('../services/prewarm');

// Smoke-test job used by health checks and tests.
registerHandler('system.ping', async (data) => ({ pong: true, echo: data }));

// ── resume.process: read → analyse → build graph ──────────────────────────────

registerHandler('resume.process', (data, queueJob) =>
  jobsSvc.run(data.jobId, queueJob, async ({ job, progress }) => {
    const { ref_id: resumeId, user_id: userId } = job;
    let resume = await resumeModel.findById(resumeId);
    if (!resume || resume.user_id !== userId) throw notFound('Resume not found');

    if (!resume.raw_text) {
      await progress('reading', 10);
      const buffer = await storage.get(resume.file_key);
      const { text, method } = await extractText(buffer, { filename: resume.original_filename, allow: ['pdf', 'docx'] });
      if (text.length < 100) throw unprocessable('We could not read enough text from this resume.');
      await resumeModel.setRawText(resumeId, text);
      resume = { ...resume, raw_text: text, _readMethod: method };
    }

    const analysed = resume.structured_data && !resume.structured_data._extraction_error && resume.status === 'parsed';
    if (!analysed) {
      await progress('analyzing', 30);
      await resumeExtraction.extract(resumeId, { userId });
    }

    if (!resume.graph_ingested || !analysed) {
      await progress('graph', 80);
      await knowledgeGraph.ingestResumeToGraph(resumeId, userId);
    }

    const done = await resumeModel.findStructuredById(resumeId);
    const sd = done.structured_data;
    return {
      resume_id: resumeId,
      summary: {
        name: sd.personal_info?.name || null,
        skills: sd.skills?.length ?? 0,
        roles: sd.experience?.length ?? 0,
        projects: sd.projects?.length ?? 0,
        total_years_experience: sd.total_years_experience ?? null,
      },
    };
  })
);

// ── jd.process: fetch (URL) → analyse → match against profile ─────────────────

registerHandler('jd.process', (data, queueJob) =>
  jobsSvc.run(data.jobId, queueJob, async ({ job, progress }) => {
    const { ref_id: jdId, user_id: userId } = job;
    const jd = await jdModel.findById(jdId);
    if (!jd || jd.user_id !== userId) throw notFound('Job description not found');

    const activeResume = await resumeModel.findActive(userId);
    if (!activeResume) {
      throw unprocessable('Your resume has not finished processing yet. Please wait for it to complete, then try again.');
    }

    if (!jd.raw_text && jd.source_url) {
      await progress('fetching', 10);
      const { text } = await textFromUrl(jd.source_url);
      await jdModel.setRawText(jdId, text);
    }

    await progress('analyzing', 30);
    const { structured_data: structured } = await jdExtraction.extractJobDescription(jdId, { userId });

    await progress('matching', 75);
    const report = await gapAnalysis.analyzeGap(userId, jd.resume_id, jdId);

    // Start writing this role's first test now, so it is ready when the user gets to it.
    await prewarm.afterJobDescription(userId, jdId).catch(() => null);

    return { jd_id: jdId, resume_id: jd.resume_id, structured_data: structured, report };
  })
);

// questions.prewarm: write the user's first test for a job description into the bank ahead of time

registerHandler(prewarm.KIND, (data, queueJob) =>
  jobsSvc.run(data.jobId, queueJob, async ({ job, progress }) => {
    const { ref_id: jdId, user_id: userId } = job;
    const jd = await jdModel.findById(jdId);
    if (!jd || jd.user_id !== userId) throw notFound('Job description not found');
    return prewarm.prewarm({
      userId,
      jdId,
      progress: (done, total) => progress('writing', total ? (done / total) * 100 : 100),
    });
  })
);

module.exports = {};
