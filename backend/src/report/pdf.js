'use strict';

/**
 * Renders a stored report as a PDF (pdfkit, pure JavaScript: no browser needed on the server).
 * The PDF is produced from the same JSON snapshot the web page shows, so they always agree.
 *
 * Built-in PDF fonts only cover Latin text, so anything else is replaced with "?" rather than
 * rendered as garbage.
 */

const PDFDocument = require('pdfkit');
const config = require('../config/env');

/** Project-authored guides are cited as corpus://authored/<slug>.md; in print, give the page that shows them. */
const readableUrl = (url) => {
  const m = /^corpus:\/\/authored\/([a-z0-9-]+)\.md$/.exec(url);
  return m ? `${config.appBaseUrl}/guides/${m[1]}` : url;
};

const COLORS = {
  ink: '#0f172a', body: '#334155', muted: '#64748b', line: '#e2e8f0', brand: '#4f46e5',
  good: '#059669', warn: '#d97706', bad: '#dc2626', band: '#eef2ff',
};
const PAGE = { margin: 48, width: 595.28, height: 841.89 };
const CONTENT_W = PAGE.width - PAGE.margin * 2;

const REPLACEMENTS = new Map([
  [0x2018, "'"], [0x2019, "'"], [0x201A, ','], [0x201C, '"'], [0x201D, '"'], [0x201E, '"'], [0x2032, "'"], [0x2033, '"'],
  // Hyphens and dashes (models often write U+2011 non-breaking hyphens: "trade-off" printed as "trade?off")
  [0x2010, '-'], [0x2011, '-'], [0x2012, '-'], [0x2013, '-'], [0x2014, '-'], [0x2015, '-'], [0x2212, '-'], [0x00AD, ''],
  [0x2022, '-'], [0x2026, '...'], [0x2039, '<'], [0x203A, '>'],
  [0x2192, '->'], [0x2190, '<-'], [0x2265, '>='], [0x2264, '<='], [0x2260, '!='], [0x2248, '~'],
  // Spaces of every width become a space; zero-width characters disappear
  [0x00A0, ' '], [0x2002, ' '], [0x2003, ' '], [0x2009, ' '], [0x200A, ' '], [0x202F, ' '], [0x205F, ' '],
  [0x200B, ''], [0x200C, ''], [0x200D, ''], [0xFEFF, ''],
]);

const drawable = (cp) => (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa1 && cp <= 0xff);

/** Keep only characters the standard PDF fonts can draw: map punctuation, strip accents ("Ł" -> "L"), else "?". */
function clean(text) {
  let out = '';
  for (const ch of String(text ?? '').replace(/\r\n?/g, '\n')) {
    const cp = ch.codePointAt(0);
    if (REPLACEMENTS.has(cp)) out += REPLACEMENTS.get(cp);
    else if (ch === '\n' || drawable(cp)) out += ch;
    else if (ch === '\t' || ch === '\r') out += ' ';
    else {
      const base = (LATIN_BASE[ch] ?? ch.normalize('NFKD').replace(/\p{M}/gu, ''));
      out += base && [...base].every((c) => drawable(c.codePointAt(0))) ? base : '?';
    }
  }
  return out;
}

// Letters that have no decomposition but a clear Latin base.
const LATIN_BASE = { Ł: 'L', ł: 'l', Đ: 'D', đ: 'd', Ħ: 'H', ħ: 'h', ı: 'i', Œ: 'OE', œ: 'oe', ẞ: 'SS' };

const scoreColor = (v10) => (v10 == null ? COLORS.muted : v10 >= 7 ? COLORS.good : v10 >= 5 ? COLORS.warn : COLORS.bad);
const dateText = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const LABEL = { learn: 'Learn', strengthen: 'Strengthen', deepen: 'Deepen', verify: 'Verify' };
const STATUS_TEXT = {
  verified_strong: 'Strong (assessed)', verified_ok: 'Solid (assessed)', verified_weak: 'Weak (assessed)',
  claimed_unverified: 'Claimed, not verified', self_reported: 'Self-rated only', doubtful_claim: 'Claimed, low self-rating', missing: 'No evidence',
};

function render(report) {
  const doc = new PDFDocument({
    size: 'A4', margins: { top: PAGE.margin, bottom: PAGE.margin + 18, left: PAGE.margin, right: PAGE.margin }, bufferPages: true,
    info: { Title: clean(`Interview readiness report - ${report.role}`), Author: 'InterviewAI', Subject: 'Interview readiness report' },
  });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const bottom = () => PAGE.height - PAGE.margin - 18;
  const ensure = (h) => {
    if (doc.y + h > bottom()) doc.addPage();
  };
  const x0 = PAGE.margin;

  const h1 = (t) => {
    ensure(40);
    doc.moveDown(0.8).font('Helvetica-Bold').fontSize(14).fillColor(COLORS.brand).text(clean(t), x0, doc.y, { width: CONTENT_W });
    doc.moveTo(x0, doc.y + 2).lineTo(x0 + CONTENT_W, doc.y + 2).strokeColor(COLORS.line).lineWidth(1).stroke();
    doc.moveDown(0.6);
  };
  const h2 = (t) => {
    ensure(28);
    doc.moveDown(0.3).font('Helvetica-Bold').fontSize(11).fillColor(COLORS.ink).text(clean(t), x0, doc.y, { width: CONTENT_W });
  };
  const p = (t, o = {}) => {
    doc.font('Helvetica').fontSize(o.size || 10).fillColor(o.color || COLORS.body).text(clean(t), x0 + (o.indent || 0), doc.y, { width: CONTENT_W - (o.indent || 0), lineGap: 2 });
  };
  const bullets = (items, o = {}) => {
    for (const it of items) {
      ensure(18);
      const y = doc.y;
      doc.font('Helvetica').fontSize(10).fillColor(COLORS.brand).text('-', x0 + 4, y, { width: 10 });
      doc.fillColor(o.color || COLORS.body).text(clean(it), x0 + 16, y, { width: CONTENT_W - 16, lineGap: 2 });
      doc.moveDown(0.15);
    }
  };
  const bar = (x, y, w, frac, color) => {
    doc.roundedRect(x, y, w, 6, 3).fill(COLORS.line);
    if (frac > 0) doc.roundedRect(x, y, Math.max(6, w * Math.min(1, frac)), 6, 3).fill(color);
  };

  // ── Cover band ────────────────────────────────────────────────────────────────
  doc.rect(0, 0, PAGE.width, 150).fill(COLORS.brand);
  doc.font('Helvetica').fontSize(10).fillColor('#c7d2fe').text('INTERVIEW READINESS REPORT', x0, 40, { characterSpacing: 1.5 });
  doc.font('Helvetica-Bold').fontSize(22).fillColor('#ffffff').text(clean(report.role), x0, 58, { width: CONTENT_W - 130, height: 28, ellipsis: true });
  doc.font('Helvetica').fontSize(11).fillColor('#e0e7ff');
  const sub = [report.company, report.seniority ? `${report.seniority} level` : null].filter(Boolean).join('  |  ');
  if (sub) doc.text(clean(sub), x0, 90, { width: CONTENT_W - 130, lineBreak: false, ellipsis: true });
  doc.fontSize(9).fillColor('#c7d2fe').text(clean(`${report.candidate?.name ? `Prepared for ${report.candidate.name}  |  ` : ''}${dateText(report.generated_at)}`), x0, 120);

  // Readiness dial
  const cx = PAGE.width - PAGE.margin - 48;
  const cy = 76;
  doc.circle(cx, cy, 46).fill('#ffffff');
  doc.font('Helvetica-Bold').fontSize(report.readiness.score == null ? 20 : 30).fillColor(COLORS.brand)
    .text(report.readiness.score == null ? 'n/a' : String(report.readiness.score), cx - 40, cy - 18, { width: 80, align: 'center' });
  doc.font('Helvetica').fontSize(8).fillColor(COLORS.muted).text('out of 100', cx - 40, cy + 14, { width: 80, align: 'center' });

  doc.y = 170;
  doc.x = x0;

  // ── Verdict & summary ─────────────────────────────────────────────────────────
  const r = report.readiness;
  doc.font('Helvetica-Bold').fontSize(16).fillColor(COLORS.ink).text(clean(r.verdict_label || 'Not enough information'), x0, doc.y, { width: CONTENT_W });
  p(`Confidence in this figure: ${r.confidence}. ${r.verified_share}% of the required-skill weight is backed by assessed results.${r.interview_score != null ? ` Interview score: ${r.interview_score}/100.` : ''}`, { color: COLORS.muted, size: 9 });
  doc.moveDown(0.5);
  p(report.narrative.summary);
  if (r.notes?.length) {
    doc.moveDown(0.4);
    bullets(r.notes, { color: COLORS.muted });
  }

  if (report.progress) {
    h1('Progress since your last report');
    const d = report.progress.readiness_delta;
    p(`Readiness ${d > 0 ? 'up' : d < 0 ? 'down' : 'unchanged'}${d ? ` by ${Math.abs(d)} points` : ''} (was ${report.progress.previous_readiness}, now ${r.score}).`);
    if (report.progress.improved.length) bullets(report.progress.improved.map((s) => `${s.skill}: ${s.from ?? 'no evidence'} -> ${s.to}`));
    if (report.progress.regressed.length) bullets(report.progress.regressed.map((s) => `${s.skill} slipped: ${s.from} -> ${s.to}`), { color: COLORS.bad });
  }

  // ── Strengths and priorities ──────────────────────────────────────────────────
  h1('What you are good at');
  bullets(report.narrative.strengths);
  h1('What to work on first');
  bullets(report.narrative.priorities);

  // ── Requirements table ────────────────────────────────────────────────────────
  h1('Skills against the job description');
  for (const q of report.requirements) {
    ensure(26);
    const y = doc.y;
    doc.font('Helvetica-Bold').fontSize(10).fillColor(COLORS.ink).text(clean(q.display), x0, y, { width: 190, lineBreak: false, ellipsis: true });
    doc.font('Helvetica').fontSize(8).fillColor(COLORS.muted).text(q.importance === 'must_have' ? 'MUST-HAVE' : 'NICE-TO-HAVE', x0, y + 12, { width: 190, lineBreak: false });
    bar(x0 + 200, y + 4, 120, (q.level ?? 0) / 10, scoreColor(q.level));
    doc.font('Helvetica-Bold').fontSize(9).fillColor(scoreColor(q.level)).text(q.level == null ? '-' : `${q.level}/10`, x0 + 328, y + 1, { width: 36, lineBreak: false });
    doc.font('Helvetica').fontSize(8).fillColor(COLORS.muted).text(clean(STATUS_TEXT[q.status] || q.status), x0 + 366, y + 2, { width: CONTENT_W - 366, lineBreak: false, ellipsis: true });
    doc.y = y + 26;
  }

  // ── Assessments ───────────────────────────────────────────────────────────────
  h1('Practice assessments');
  if (!report.assessments.count) {
    p('No assessments completed yet for this role. Take a quiz or test on the required skills to verify your level.');
  } else {
    p(`${report.assessments.count} completed${report.assessments.average != null ? `, average ${report.assessments.average}/10` : ''}.`);
    doc.moveDown(0.3);
    for (const s of report.assessments.per_skill.slice(0, 12)) {
      ensure(16);
      const y = doc.y;
      doc.font('Helvetica').fontSize(9.5).fillColor(COLORS.body).text(clean(s.skill), x0, y, { width: 190, lineBreak: false, ellipsis: true });
      bar(x0 + 200, y + 3, 120, s.score / 10, scoreColor(s.score));
      doc.font('Helvetica-Bold').fontSize(9).fillColor(scoreColor(s.score)).text(`${s.score}/10`, x0 + 328, y, { width: 40, lineBreak: false });
      doc.font('Helvetica').fontSize(8).fillColor(COLORS.muted).text(`${s.questions} question${s.questions === 1 ? '' : 's'}`, x0 + 372, y + 1, { lineBreak: false });
      doc.y = y + 16;
    }
  }

  // ── Interview ─────────────────────────────────────────────────────────────────
  h1('Mock interview');
  const iv = report.interview;
  if (!iv) {
    p('No mock interview completed yet. A mock interview adds your technical depth under questioning, behavioural answers and communication to this report.');
  } else {
    p(`Overall ${iv.overall}/10, completed ${dateText(iv.completed_at)}.`);
    const dims = [['Technical', iv.dimensions.technical], ['Behavioural', iv.dimensions.behavioural], ['Role fit', iv.dimensions.role_fit], ['Communication', iv.dimensions.communication]].filter(([, v]) => v != null);
    doc.moveDown(0.3);
    for (const [label, v] of dims) {
      ensure(16);
      const y = doc.y;
      doc.font('Helvetica').fontSize(9.5).fillColor(COLORS.body).text(label, x0, y, { width: 100, lineBreak: false });
      bar(x0 + 110, y + 3, 150, v / 10, scoreColor(v));
      doc.font('Helvetica-Bold').fontSize(9).fillColor(scoreColor(v)).text(`${v}/10`, x0 + 268, y, { lineBreak: false });
      doc.y = y + 16;
    }
    if (iv.summary) { doc.moveDown(0.3); p(iv.summary); }
    if (iv.strengths.length) { h2('Strengths shown'); bullets(iv.strengths); }
    if (iv.improvements.length) { h2('To improve'); bullets(iv.improvements); }
    if (iv.graph_insights.length) { h2('Compared with your profile'); bullets(iv.graph_insights); }
    if (iv.note) { doc.moveDown(0.3); p(iv.note, { size: 8, color: COLORS.muted }); }
  }

  // ── Plan ──────────────────────────────────────────────────────────────────────
  h1('Your study plan');
  p(report.plan.note, { color: COLORS.muted, size: 9 });
  if (!report.plan.phases.length) p('Nothing to add: you meet the requirements we could measure.');
  for (const ph of report.plan.phases) {
    h2(`Phase ${ph.phase} - weeks ${ph.weeks} (about ${ph.planned_hours} of ${ph.capacity_hours} hours)`);
    for (const it of ph.items) {
      ensure(40);
      const y = doc.y;
      doc.font('Helvetica-Bold').fontSize(10).fillColor(COLORS.ink).text(clean(`${LABEL[it.action] || ''}: ${it.skill}`), x0 + 4, y, { width: CONTENT_W - 60, lineBreak: false, ellipsis: true });
      doc.font('Helvetica').fontSize(9).fillColor(COLORS.muted).text(`~${it.hours} h`, x0, y, { width: CONTENT_W, align: 'right', lineBreak: false });
      doc.y = y + 14;
      if (it.reason) p(it.reason, { size: 9, color: COLORS.muted, indent: 4 });
      for (const res of it.resources || []) p(`Read: ${res.title}${res.url ? ` (${readableUrl(res.url)})` : ''}`, { size: 8.5, color: COLORS.brand, indent: 4 });
      doc.moveDown(0.3);
    }
  }
  if (report.plan.later.length) {
    h2('Later');
    bullets(report.plan.later.map((i) => `${i.title} (~${i.hours} h)`));
  }
  if (report.narrative.next_steps?.length) { h2('Next steps'); bullets(report.narrative.next_steps); }

  // ── Footer on every page ──────────────────────────────────────────────────────
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i += 1) {
    doc.switchToPage(range.start + i);
    const saved = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // otherwise drawing in the margin would add a page
    doc.font('Helvetica').fontSize(8).fillColor(COLORS.muted)
      .text(clean(`InterviewAI  |  ${report.role}  |  ${dateText(report.generated_at)}  |  Page ${i + 1} of ${range.count}`), x0, PAGE.height - 36, { width: CONTENT_W, align: 'center', lineBreak: false });
    doc.page.margins.bottom = saved;
  }
  doc.end();
  return done;
}

module.exports = { render, clean };
