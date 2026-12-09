'use strict';

/**
 * Skill ontology — maps every spelling of a skill ("React.js", "reactjs",
 * "ReactJS") to ONE canonical skill, so the knowledge graph and gap analysis
 * compare like with like.
 *
 *   canonical `name`  → lowercase key, also the Neo4j Skill node key ("node.js")
 *   `display_name`    → what users see ("Node.js")
 *
 * Logic is separated from persistence: the resolver takes a `store`
 * ({ loadAll, insertSkill }), which keeps it unit-testable without a database.
 */

const MAX_SKILL_LENGTH = 60;

/** Lookup key: lowercase; '&'→'and'; strip everything but letters, digits and the + # symbols. */
function aliasKey(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9+#]/g, '');
}

/** Tidy a raw extracted skill string; returns null if it isn't a plausible skill. */
function cleanSkillName(raw) {
  const s = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–•*·,;:]+|[\s,;:.]+$/g, '')
    .trim();
  if (!s || s.length > MAX_SKILL_LENGTH || !aliasKey(s)) return null;
  // Sentences are not skills.
  if (s.split(' ').length > 6) return null;
  return s;
}

function createSkillResolver({ store, log = console }) {
  let cache = null; // aliasKey -> { name, display_name, category }
  let loading = null;

  async function load() {
    if (cache) return cache;
    if (!loading) {
      loading = store.loadAll().then((rows) => {
        const map = new Map();
        for (const r of rows) map.set(r.alias_key, { name: r.name, display_name: r.display_name, category: r.category });
        cache = map;
        loading = null;
        return map;
      });
    }
    return loading;
  }

  /**
   * Resolve a list of raw skill strings.
   * @param {string[]} names
   * @param {{ category?: string }} [opts] category used when a brand-new skill is created
   * @returns {Promise<Map<string, {name:string, display_name:string, category:string|null, created:boolean}>>}
   *          keyed by the ORIGINAL input string; invalid inputs are omitted
   */
  async function resolveMany(names, opts = {}) {
    const map = await load();
    const out = new Map();

    for (const raw of new Set(names)) {
      const cleaned = cleanSkillName(raw);
      if (!cleaned) continue;
      const key = aliasKey(cleaned);

      let hit = map.get(key);
      let created = false;
      if (!hit) {
        const skill = {
          name: cleaned.toLowerCase(),
          display_name: cleaned,
          category: opts.category || null,
        };
        try {
          // The store handles races: on conflict it returns the existing row.
          hit = await store.insertSkill(skill, key);
        } catch (err) {
          log.warn?.({ err: err.message, skill: cleaned }, 'could not persist new skill; using it in-memory only');
          hit = skill;
        }
        map.set(key, hit);
        created = true;
      }
      out.set(raw, { ...hit, created });
    }
    return out;
  }

  const invalidate = () => {
    cache = null;
  };

  return { resolveMany, invalidate };
}

module.exports = { aliasKey, cleanSkillName, createSkillResolver, MAX_SKILL_LENGTH };
