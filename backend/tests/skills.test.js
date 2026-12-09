import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { aliasKey, cleanSkillName, createSkillResolver } = require('../src/services/skills.service.js');
const { normalizeResume, normalizeJd } = require('../src/services/normalize.js');
const { flatten } = require('../scripts/seed-skills.js');

/** In-memory store seeded from the real ontology, mirroring models/skill.js. */
function makeStore() {
  const rows = [];
  for (const { display, category, aliases } of flatten()) {
    for (const a of new Set([display, ...aliases].map(aliasKey))) {
      rows.push({ alias_key: a, name: display.toLowerCase(), display_name: display, category });
    }
  }
  return {
    rows,
    loadAll: vi.fn(async () => rows),
    insertSkill: vi.fn(async (skill, key) => {
      rows.push({ alias_key: key, ...skill });
      return skill;
    }),
  };
}

describe('aliasKey', () => {
  it.each([
    ['Node.js', 'nodejs'],
    ['node js', 'nodejs'],
    ['NodeJS', 'nodejs'],
    ['React.js', 'reactjs'],
    ['C++', 'c++'],
    ['C#', 'c#'],
    ['CI/CD', 'cicd'],
    ['Machine-Learning', 'machinelearning'],
    ['R&D', 'randd'],
  ])('%s → %s', (input, key) => expect(aliasKey(input)).toBe(key));
});

describe('cleanSkillName', () => {
  it('trims noise and rejects sentences and empties', () => {
    expect(cleanSkillName('  • React,  ')).toBe('React');
    expect(cleanSkillName('')).toBeNull();
    expect(cleanSkillName('---')).toBeNull();
    expect(cleanSkillName('experienced in building scalable distributed systems at scale')).toBeNull();
    expect(cleanSkillName('x'.repeat(80))).toBeNull();
  });
});

describe('seed ontology integrity', () => {
  it('has no alias that maps to two different skills', () => {
    const owner = new Map();
    const clashes = [];
    for (const { display, aliases } of flatten()) {
      for (const a of new Set([display, ...aliases].map(aliasKey))) {
        if (owner.has(a) && owner.get(a) !== display) clashes.push(`${a}: ${owner.get(a)} vs ${display}`);
        owner.set(a, display);
      }
    }
    expect(clashes).toEqual([]);
  });

  it('has unique canonical names', () => {
    const names = flatten().map((e) => e.display.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('resolver', () => {
  it('maps spelling variants to one canonical skill', async () => {
    const r = createSkillResolver({ store: makeStore() });
    const out = await r.resolveMany(['ReactJS', 'react.js', 'React', 'k8s', 'Postgres', 'JS']);
    expect(out.get('ReactJS').name).toBe('react');
    expect(out.get('react.js').name).toBe('react');
    expect(out.get('React').name).toBe('react');
    expect(out.get('k8s').name).toBe('kubernetes');
    expect(out.get('Postgres').display_name).toBe('PostgreSQL');
    expect(out.get('JS').name).toBe('javascript');
    expect(out.get('React').created).toBe(false);
  });

  it('creates unknown skills once and reuses them', async () => {
    const store = makeStore();
    const r = createSkillResolver({ store });
    const a = await r.resolveMany(['Zephyr RTOS']);
    expect(a.get('Zephyr RTOS')).toMatchObject({ name: 'zephyr rtos', created: true });
    const b = await r.resolveMany(['zephyr-rtos']);
    expect(b.get('zephyr-rtos')).toMatchObject({ name: 'zephyr rtos', created: false });
    expect(store.insertSkill).toHaveBeenCalledTimes(1);
  });

  it('omits invalid inputs and survives a failing store', async () => {
    const store = makeStore();
    store.insertSkill.mockRejectedValue(new Error('db down'));
    const r = createSkillResolver({ store, log: { warn() {} } });
    const out = await r.resolveMany(['', '...', 'Brand New Tool']);
    expect([...out.keys()]).toEqual(['Brand New Tool']);
  });
});

describe('normalizeResume', () => {
  const resolver = () => createSkillResolver({ store: makeStore() });

  it('merges duplicate skills, keeps max years, and adds skills evidenced elsewhere', async () => {
    const sd = {
      skills: [
        { name: 'React', category: 'framework', years_experience: 2 },
        { name: 'ReactJS', category: 'framework', years_experience: 3 },
        { name: 'Python', category: 'language', years_experience: null },
      ],
      projects: [{ name: 'P', description: '', skills_used: ['react.js', 'Docker'], duration: null }],
      experience: [{ company: 'C', role: 'R', duration: '', responsibilities: [], skills_used: ['K8s', 'k8s'] }],
      education: [],
    };
    const out = await normalizeResume(sd, resolver());

    const react = out.skills.filter((s) => s.canonical === 'react');
    expect(react).toHaveLength(1);
    expect(react[0]).toMatchObject({ name: 'React', years_experience: 3 });
    expect(out.projects[0].skills_used).toEqual(['React', 'Docker']);
    expect(out.experience[0].skills_used).toEqual(['Kubernetes']); // deduped
    const inferred = out.skills.filter((s) => s.inferred).map((s) => s.canonical);
    expect(inferred).toEqual(expect.arrayContaining(['docker', 'kubernetes']));
  });
});

describe('normalizeJd', () => {
  it('merges duplicates and lets must_have win', async () => {
    const sd = {
      role_title: 'Dev',
      required_skills: [
        { name: 'Node', importance: 'nice_to_have', category: 'framework' },
        { name: 'Node.js', importance: 'must_have', category: 'framework' },
        { name: 'AWS', importance: 'nice_to_have', category: 'cloud' },
      ],
    };
    const out = await normalizeJd(sd, createSkillResolver({ store: makeStore() }));
    expect(out.required_skills).toHaveLength(2);
    expect(out.required_skills.find((s) => s.canonical === 'node.js').importance).toBe('must_have');
  });
});
