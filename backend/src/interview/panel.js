'use strict';

/**
 * The interview panel and its flow.
 *
 * The MODERATOR (this module + the service) owns the structure. Panelists never free-chat: each
 * phase has one speaker and a question quota, so interviews are controllable and reproducible.
 *
 *   intro -> warmup -> technical -> behavioural -> role_fit -> candidate_questions -> close
 */

const PANEL = Object.freeze({
  moderator: {
    key: 'moderator',
    name: 'Morgan',
    title: 'Interview Lead',
    persona: 'You are Morgan, the interview lead. You keep the interview on track: warm, organised and concise.',
  },
  hr: {
    key: 'hr',
    name: 'Priya',
    title: 'HR Partner',
    persona:
      'You are Priya, an HR partner. You care about motivation, communication, values and how the candidate works with people. Warm and curious; you never grill.',
  },
  technical: {
    key: 'technical',
    name: 'Alex',
    title: 'Senior Engineer',
    persona:
      'You are Alex, a senior engineer. You ask precise, practical technical questions and probe reasoning, trade-offs and depth. Direct but friendly; you never lecture or give away answers.',
  },
  behavioural: {
    key: 'behavioural',
    name: 'Sam',
    title: 'Engineering Manager',
    persona:
      'You are Sam, an engineering manager running the behavioural round. You ask for specific past situations and listen for the situation, the candidate\'s own actions and the result.',
  },
  hiring_manager: {
    key: 'hiring_manager',
    name: 'Jordan',
    title: 'Hiring Manager',
    persona:
      'You are Jordan, the hiring manager. You test judgement and role fit with realistic scenarios, and you decide whether the candidate could succeed in this role.',
  },
});

// Spare names, used when a panelist's name would be the candidate's own ("Welcome, Priya ... you'll meet Priya").
const SPARE_NAMES = ['Robin', 'Nadia', 'Chris', 'Taylor', 'Casey', 'Elena', 'Omar'];

/**
 * The names this interview's panel uses: the defaults, except that any panelist sharing the candidate's
 * first name takes a spare name. Stored in the interview's config at start so it never changes mid-interview.
 * @returns {Record<string,string>} panelist key -> name
 */
function panelNamesFor(candidateFirstName) {
  const clash = (n) => candidateFirstName && n.toLowerCase() === String(candidateFirstName).toLowerCase();
  const names = Object.fromEntries(Object.values(PANEL).map((p) => [p.key, p.name]));
  const taken = new Set(Object.values(names).map((n) => n.toLowerCase()));
  for (const key of Object.keys(names)) {
    if (!clash(names[key])) continue;
    const spare = SPARE_NAMES.find((n) => !clash(n) && !taken.has(n.toLowerCase()));
    taken.add(spare.toLowerCase());
    names[key] = spare;
  }
  return names;
}

/** A panel with this interview's names (persona text included). Old interviews without stored names get the defaults. */
function panelFor(names) {
  if (!names) return PANEL;
  return Object.fromEntries(
    Object.values(PANEL).map((p) => {
      const name = names[p.key] || p.name;
      return [p.key, { ...p, name, persona: p.persona.replace(`You are ${p.name},`, `You are ${name},`) }];
    })
  );
}

const PHASE_ORDER = ['intro', 'warmup', 'technical', 'behavioural', 'role_fit', 'candidate_questions', 'close'];

const SPEAKER_FOR_PHASE = {
  intro: 'moderator',
  warmup: 'hr',
  technical: 'technical',
  behavioural: 'behavioural',
  role_fit: 'hiring_manager',
  candidate_questions: 'moderator',
  close: 'moderator',
};

/** Phases whose questions are scored and count against the question budget. */
const QUESTION_PHASES = ['warmup', 'technical', 'behavioural', 'role_fit'];

const LIMITS = { min: 6, default: 12, max: 24 };

/**
 * Split the question budget across the phases: technical gets the most, then behavioural,
 * then role fit; warm-up is a single question. Always sums to `maxQuestions`.
 * @returns {Array<{ key:string, speaker:string, quota:number }>}
 */
function allocatePlan(maxQuestions = LIMITS.default) {
  const n = Number(maxQuestions);
  if (!Number.isInteger(n) || n < LIMITS.min || n > LIMITS.max) {
    const { AppError } = require('../lib/errors');
    throw new AppError(422, 'INVALID_LENGTH', `An interview needs between ${LIMITS.min} and ${LIMITS.max} questions.`);
  }
  const warmup = 1;
  const rest = n - warmup;
  const technical = Math.round(rest * 0.45);
  const behavioural = Math.round(rest * 0.3);
  const roleFit = rest - technical - behavioural;
  const quotas = { intro: 0, warmup, technical, behavioural, role_fit: roleFit, candidate_questions: 0, close: 0 };
  return PHASE_ORDER.map((key) => ({ key, speaker: SPEAKER_FOR_PHASE[key], quota: quotas[key] }));
}

/** Public description of the panel for the UI. */
const describePanel = (panel = PANEL) => Object.values(panel).map(({ key, name, title }) => ({ key, name, title }));

const COMPETENCIES = {
  ownership: 'taking ownership of a problem end to end',
  collaboration: 'working with teammates toward a shared goal',
  conflict: 'handling a disagreement or conflict constructively',
  failure: 'a mistake or failure and what they learned from it',
  leadership: 'leading or influencing others without relying on authority',
  ambiguity: 'making progress when requirements were unclear',
};

/** Order competencies by what matters at this seniority. */
function competencyOrder(seniority) {
  const senior = ['leadership', 'ownership', 'conflict', 'ambiguity', 'failure', 'collaboration'];
  const mid = ['ownership', 'collaboration', 'conflict', 'failure', 'ambiguity', 'leadership'];
  const entry = ['collaboration', 'failure', 'ownership', 'conflict', 'ambiguity', 'leadership'];
  return seniority === 'senior' || seniority === 'lead' ? senior : seniority === 'entry' ? entry : mid;
}

function pickCompetency(seniority, covered = []) {
  const name = competencyOrder(seniority).find((c) => !covered.includes(c)) ?? competencyOrder(seniority)[covered.length % 6];
  return { kind: 'competency', name, display: name, description: COMPETENCIES[name] };
}

module.exports = {
  PANEL,
  PHASE_ORDER,
  SPEAKER_FOR_PHASE,
  QUESTION_PHASES,
  LIMITS,
  COMPETENCIES,
  allocatePlan,
  describePanel,
  pickCompetency,
  competencyOrder,
  panelNamesFor,
  panelFor,
};
