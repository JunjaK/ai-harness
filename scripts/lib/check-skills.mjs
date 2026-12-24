// Skill validation for skills/*/SKILL.md, codex/skills/*/SKILL.md, and .agents/skills/* links.
// Checks YAML frontmatter validity and the Antigravity 24KB (24,576 bytes) per-SKILL.md size cap.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { readFrontmatter } from './frontmatter.mjs';

export const MAX_SKILL_BYTES = 24 * 1024;
const NAME_RE = /^[a-z0-9-]{1,64}$/;

/**
 * Check all skills inside one skill root directory (`skills` or `codex/skills`).
 * @param {string} root
 * @param {string} relDir
 * @param {string[]} errors
 * @returns {number} number of skills checked
 */
function checkSkillTree(root, relDir, errors) {
  const absDir = join(root, relDir);
  if (!existsSync(absDir)) {
    errors.push(`${relDir}/: directory not found`);
    return 0;
  }
  const dirs = readdirSync(absDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  if (dirs.length === 0) {
    errors.push(`${relDir}/: contains 0 skills (empty check is a failure)`);
    return 0;
  }

  for (const dir of dirs) {
    const where = `${relDir}/${dir.name}`;
    const skillFile = join(absDir, dir.name, 'SKILL.md');
    if (!existsSync(skillFile)) {
      errors.push(`${where}: SKILL.md is missing`);
      continue;
    }
    const content = readFileSync(skillFile, 'utf8');
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > MAX_SKILL_BYTES) {
      errors.push(`${where}/SKILL.md: ${bytes} bytes exceeds the ${MAX_SKILL_BYTES}-byte (24KB) Antigravity limit — move reference material to resources/`);
    }
    const fields = readFrontmatter(content);
    if (!fields) {
      errors.push(`${where}/SKILL.md: missing YAML frontmatter`);
      continue;
    }
    if (fields.name !== dir.name) {
      errors.push(`${where}/SKILL.md: frontmatter name (${fields.name ?? 'missing'}) does not match directory name "${dir.name}"`);
    }
    if (fields.name && !NAME_RE.test(fields.name)) {
      errors.push(`${where}/SKILL.md: name must match /^[a-z0-9-]{1,64}$/ (got ${JSON.stringify(fields.name)})`);
    }
    if (!fields.description || !fields.description.trim()) {
      errors.push(`${where}/SKILL.md: missing description`);
    } else if (fields.description.length > 1024) {
      errors.push(`${where}/SKILL.md: description exceeds 1024 characters (${fields.description.length})`);
    }
  }
  return dirs.length;
}

/**
 * Validate Claude skills, Codex skills, and `.agents/skills/*` links.
 * @param {string} root
 * @returns {{ errors: string[], checked: number }}
 */
export function checkSkills(root) {
  /** @type {string[]} */
  const errors = [];
  let checked = 0;
  checked += checkSkillTree(root, 'skills', errors);
  if (existsSync(join(root, 'codex'))) {
    checked += checkSkillTree(root, 'codex/skills', errors);
  }
  const agentsSkillsDir = join(root, '.agents', 'skills');
  if (existsSync(agentsSkillsDir)) {
    const entries = readdirSync(agentsSkillsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      checked += 1;
      const target = join(agentsSkillsDir, entry.name, 'SKILL.md');
      if (!existsSync(target)) {
        errors.push(`.agents/skills/${entry.name}: broken link or missing SKILL.md`);
      }
    }
  }
  return { errors, checked };
}
