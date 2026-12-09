'use strict';

/**
 * Canonicalize skills inside extracted resume / JD data using the skill ontology.
 * Pure with respect to I/O: the resolver is passed in.
 *
 * `resolver.resolveMany(names)` → Map(rawName → { name, display_name, category })
 */

const maxOrNull = (a, b) => (a == null ? b : b == null ? a : Math.max(a, b));

const uniq = (arr) => [...new Set(arr)];

async function normalizeResume(sd, resolver) {
  const names = [
    ...(sd.skills || []).map((s) => s.name),
    ...(sd.projects || []).flatMap((p) => p.skills_used || []),
    ...(sd.experience || []).flatMap((e) => e.skills_used || []),
  ];
  const resolved = await resolver.resolveMany(names);
  const display = (raw) => resolved.get(raw)?.display_name;

  // Top-level skills: merge duplicates ("React" + "ReactJS") under one canonical entry.
  const merged = new Map();
  for (const s of sd.skills || []) {
    const c = resolved.get(s.name);
    if (!c) continue;
    const prev = merged.get(c.name);
    if (prev) prev.years_experience = maxOrNull(prev.years_experience, s.years_experience);
    else merged.set(c.name, { name: c.display_name, canonical: c.name, category: s.category, years_experience: s.years_experience ?? null });
  }

  const mapUsed = (list) => uniq((list || []).map(display).filter(Boolean));
  const projects = (sd.projects || []).map((p) => ({ ...p, skills_used: mapUsed(p.skills_used) }));
  const experience = (sd.experience || []).map((e) => ({ ...e, skills_used: mapUsed(e.skills_used) }));

  // A skill used in a project or job is evidence even if the skills section omits it.
  for (const raw of names) {
    const c = resolved.get(raw);
    if (c && !merged.has(c.name)) {
      merged.set(c.name, { name: c.display_name, canonical: c.name, category: 'tool', years_experience: null, inferred: true });
    }
  }

  return { ...sd, skills: [...merged.values()], projects, experience };
}

async function normalizeJd(sd, resolver) {
  const resolved = await resolver.resolveMany((sd.required_skills || []).map((s) => s.name));
  const merged = new Map();
  for (const s of sd.required_skills || []) {
    const c = resolved.get(s.name);
    if (!c) continue;
    const prev = merged.get(c.name);
    if (!prev) {
      merged.set(c.name, { name: c.display_name, canonical: c.name, importance: s.importance, category: s.category });
    } else if (s.importance === 'must_have') {
      prev.importance = 'must_have'; // the stricter requirement wins
    }
  }
  return { ...sd, required_skills: [...merged.values()] };
}

module.exports = { normalizeResume, normalizeJd };
