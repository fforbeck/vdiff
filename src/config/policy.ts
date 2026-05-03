import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import picomatch from "picomatch";
import type { FindingCaps } from "../output/types/result.js";
import type { Severity } from "../output/types/common.js";
import type { Inference } from "../output/types/findings.js";
import { VALID_RISK_CATEGORIES, VALID_SKIP_SECTIONS } from "../output/types/common.js";

const RULES_DIR = ".vdiff/rules";

// ── Types ────────────────────────────────────────────────────────────────────

export interface SkipDirective {
  type: "category" | "section";
  value: string;
}

export interface ScopedSkip {
  globs: string[];
  directives: SkipDirective[];
}

export interface ScopedRule {
  globs: string[];
  text: string;
}

export interface ReviewPolicy {
  severityText?: string;
  caps?: Partial<FindingCaps>;
  skipGlobal: SkipDirective[];
  skipScoped: ScopedSkip[];
  rulesText?: string;
  rulesScoped: ScopedRule[];
  warnings: string[];
}

// ── Main loader ──────────────────────────────────────────────────────────────

export function loadReviewPolicy(rulesDir: string = RULES_DIR): ReviewPolicy {
  const policy: ReviewPolicy = {
    skipGlobal: [],
    skipScoped: [],
    rulesScoped: [],
    warnings: [],
  };

  if (!existsSync(rulesDir)) return policy;

  let files: string[];
  try {
    files = readdirSync(rulesDir)
      .filter(f => f.endsWith(".md") || f.endsWith(".txt"))
      .sort();
  } catch {
    return policy;
  }

  if (files.length === 0) return policy;

  const severityParts: string[] = [];
  const rulesParts: string[] = [];

  for (const file of files) {
    try {
      const raw = readFileSync(join(rulesDir, file), "utf-8").trim();
      if (!raw) continue;

      const parsed = parseRuleFile(raw, file, policy.warnings);
      const isScoped = parsed.globs.length > 0;

      if (parsed.severityText) severityParts.push(parsed.severityText);

      if (parsed.caps) {
        policy.caps = { ...policy.caps, ...parsed.caps };
      }

      for (const d of parsed.skipDirectives) {
        if (isScoped) {
          let existing = policy.skipScoped.find(
            s => JSON.stringify(s.globs) === JSON.stringify(parsed.globs)
          );
          if (!existing) {
            existing = { globs: parsed.globs, directives: [] };
            policy.skipScoped.push(existing);
          }
          existing.directives.push(d);
        } else {
          policy.skipGlobal.push(d);
        }
      }

      if (parsed.freeText) {
        if (isScoped) {
          policy.rulesScoped.push({ globs: parsed.globs, text: parsed.freeText });
        } else {
          rulesParts.push(parsed.freeText);
        }
      }
    } catch {
      // skip unreadable files
    }
  }

  if (severityParts.length > 0) policy.severityText = severityParts.join("\n");
  if (rulesParts.length > 0) policy.rulesText = rulesParts.join("\n");

  return policy;
}

// ── Single file parser ───────────────────────────────────────────────────────

interface ParsedRuleFile {
  globs: string[];
  severityText?: string;
  caps?: Partial<FindingCaps>;
  skipDirectives: SkipDirective[];
  freeText?: string;
}

const HEADING_RE = /^#{1,6}\s+(.+)$/;
const CAPS_RE = /^max\s+(high|medium|low)\s*:\s*(\d+|unlimited)$/i;
const SKIP_CATEGORY_RE = /^skip\s+category\s*:\s*(.+)$/i;
const SKIP_SECTION_RE = /^skip\s+section\s*:\s*(.+)$/i;
const SKIP_LEGACY_RE = /^skip\s*:\s*(.+)$/i;

type SectionKind = "severity" | "caps" | "skip" | "free";

function classifyHeading(text: string): SectionKind {
  const lower = text.trim().toLowerCase();
  if (lower === "severity" || lower === "severity calibration") return "severity";
  if (lower === "caps" || lower === "finding caps") return "caps";
  if (lower === "skip" || lower === "skips") return "skip";
  return "free";
}

export function parseRuleFile(
  content: string,
  filename: string,
  warnings: string[],
): ParsedRuleFile {
  const result: ParsedRuleFile = { globs: [], skipDirectives: [] };

  const { body, globs } = extractFrontmatter(content);
  result.globs = globs;

  const lines = body.split("\n");
  let currentSection: SectionKind = "free";

  const severityLines: string[] = [];
  const freeLines: string[] = [];
  const capsPartial: Partial<FindingCaps> = {};
  let hasCaps = false;

  for (const line of lines) {
    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      currentSection = classifyHeading(headingMatch[1]);
      if (currentSection === "free") {
        freeLines.push(line);
      }
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      if (currentSection === "severity") severityLines.push("");
      else if (currentSection === "free") freeLines.push("");
      continue;
    }

    switch (currentSection) {
      case "severity":
        severityLines.push(line);
        break;

      case "caps": {
        const capsMatch = trimmed.match(CAPS_RE);
        if (capsMatch) {
          const sev = capsMatch[1].toLowerCase() as Severity;
          const val = capsMatch[2].toLowerCase() === "unlimited" ? null : parseInt(capsMatch[2], 10);
          capsPartial[sev] = val;
          hasCaps = true;
        }
        break;
      }

      case "skip":
        parseSkipLine(trimmed, filename, result.skipDirectives, warnings);
        break;

      case "free":
        if (parseSkipLineLegacy(trimmed, filename, result.skipDirectives, warnings)) {
          // consumed as skip directive
        } else {
          freeLines.push(line);
        }
        break;
    }
  }

  const severityText = severityLines.join("\n").trim();
  if (severityText) result.severityText = severityText;

  if (hasCaps) result.caps = capsPartial;

  const freeText = freeLines.join("\n").trim();
  if (freeText) result.freeText = freeText;

  return result;
}

function parseSkipLine(
  trimmed: string,
  filename: string,
  directives: SkipDirective[],
  warnings: string[],
): void {
  const catMatch = trimmed.match(SKIP_CATEGORY_RE);
  if (catMatch) {
    const val = catMatch[1].trim().toLowerCase();
    if ((VALID_RISK_CATEGORIES as readonly string[]).includes(val)) {
      directives.push({ type: "category", value: val });
    } else {
      warnings.push(`Unknown skip category "${val}" in ${filename}. Valid: ${[...VALID_RISK_CATEGORIES].join(", ")}`);
    }
    return;
  }

  const secMatch = trimmed.match(SKIP_SECTION_RE);
  if (secMatch) {
    const val = secMatch[1].trim().toLowerCase();
    if ((VALID_SKIP_SECTIONS as readonly string[]).includes(val)) {
      directives.push({ type: "section", value: val });
    } else {
      warnings.push(`Unknown skip section "${val}" in ${filename}. Valid: ${[...VALID_SKIP_SECTIONS].join(", ")}`);
    }
    return;
  }

  // Also try legacy format within ## Skip sections
  parseSkipLineLegacy(trimmed, filename, directives, warnings);
}

function parseSkipLineLegacy(
  trimmed: string,
  filename: string,
  directives: SkipDirective[],
  warnings: string[],
): boolean {
  // Strip leading "- " for list items
  const stripped = trimmed.replace(/^-\s*/, "");

  const catNew = stripped.match(SKIP_CATEGORY_RE);
  if (catNew) {
    const val = catNew[1].trim().toLowerCase();
    if ((VALID_RISK_CATEGORIES as readonly string[]).includes(val)) {
      directives.push({ type: "category", value: val });
      return true;
    }
    warnings.push(`Unknown skip category "${val}" in ${filename}. Valid: ${[...VALID_RISK_CATEGORIES].join(", ")}`);
    return true;
  }

  const secNew = stripped.match(SKIP_SECTION_RE);
  if (secNew) {
    const val = secNew[1].trim().toLowerCase();
    if ((VALID_SKIP_SECTIONS as readonly string[]).includes(val)) {
      directives.push({ type: "section", value: val });
      return true;
    }
    warnings.push(`Unknown skip section "${val}" in ${filename}. Valid: ${[...VALID_SKIP_SECTIONS].join(", ")}`);
    return true;
  }

  const legacy = stripped.match(SKIP_LEGACY_RE);
  if (legacy) {
    const val = legacy[1].trim().toLowerCase();
    if ((VALID_SKIP_SECTIONS as readonly string[]).includes(val)) {
      directives.push({ type: "section", value: val });
      return true;
    }
    if ((VALID_RISK_CATEGORIES as readonly string[]).includes(val)) {
      directives.push({ type: "category", value: val });
      return true;
    }
    warnings.push(`Unknown skip value "${val}" in ${filename}. Valid: ${[...VALID_RISK_CATEGORIES, ...VALID_SKIP_SECTIONS].join(", ")}`);
    return true;
  }

  return false;
}

// ── Frontmatter parser ───────────────────────────────────────────────────────

function extractFrontmatter(content: string): { body: string; globs: string[] } {
  if (!content.startsWith("---")) {
    return { body: content, globs: [] };
  }

  const endIdx = content.indexOf("\n---", 3);
  if (endIdx === -1) {
    return { body: content, globs: [] };
  }

  const frontmatter = content.slice(3, endIdx).trim();
  const body = content.slice(endIdx + 4).trim();
  const globs: string[] = [];

  let inPaths = false;
  for (const line of frontmatter.split("\n")) {
    const trimmed = line.trim();

    if (trimmed === "paths:" || trimmed.startsWith("paths:")) {
      inPaths = true;
      const inline = trimmed.slice(6).trim();
      if (inline) {
        // paths: ["glob1", "glob2"] or paths: glob
        const arrayMatch = inline.match(/^\[(.+)\]$/);
        if (arrayMatch) {
          for (const item of arrayMatch[1].split(",")) {
            const g = item.trim().replace(/^["']|["']$/g, "");
            if (g) globs.push(g);
          }
        } else {
          const g = inline.replace(/^["']|["']$/g, "");
          if (g) globs.push(g);
        }
        inPaths = false;
      }
      continue;
    }

    if (inPaths && trimmed.startsWith("-")) {
      const g = trimmed.slice(1).trim().replace(/^["']|["']$/g, "");
      if (g) globs.push(g);
      continue;
    }

    if (inPaths && !trimmed.startsWith("-") && trimmed.length > 0) {
      inPaths = false;
    }
  }

  return { body, globs };
}

// ── Policy application helpers ───────────────────────────────────────────────

/**
 * Build Sets of global skip categories/sections from the policy (backward-compatible
 * with the old CustomRulesResult shape).
 */
export function getGlobalSkips(policy: ReviewPolicy): {
  skipCategories: Set<string>;
  skipSections: Set<string>;
} {
  const skipCategories = new Set<string>();
  const skipSections = new Set<string>();
  for (const d of policy.skipGlobal) {
    if (d.type === "category") skipCategories.add(d.value);
    else skipSections.add(d.value);
  }
  return { skipCategories, skipSections };
}

/**
 * Apply scoped skip directives to inferences — removes inferences whose file
 * matches a scoped skip glob and whose category or section is in the skip set.
 */
export function applyScopedSkips(
  inferences: Inference[],
  scopedSkips: ScopedSkip[],
  warnings?: string[],
): { filtered: Inference[]; suppressed: number } {
  if (scopedSkips.length === 0) return { filtered: inferences, suppressed: 0 };

  const matchers = compileScopedMatchers(scopedSkips, warnings);

  let suppressed = 0;
  const filtered = inferences.filter(inf => {
    for (const m of matchers) {
      if (!m.isMatch(inf.file)) continue;
      if (m.categories.has(inf.category) || m.sections.has("inferences")) {
        suppressed++;
        return false;
      }
    }
    return true;
  });

  return { filtered, suppressed };
}

/**
 * Apply scoped section-skip directives to file-based items (facts, checklist, etc.).
 * Returns only items whose file does NOT match a scoped skip with the given section.
 */
export function applyScopedSectionSkips<T extends { file: string }>(
  items: T[],
  scopedSkips: ScopedSkip[],
  section: string,
  warnings?: string[],
): { filtered: T[]; suppressed: number } {
  if (scopedSkips.length === 0 || items.length === 0) return { filtered: items, suppressed: 0 };

  const matchers = compileScopedMatchers(scopedSkips, warnings);
  const relevant = matchers.filter(m => m.sections.has(section));
  if (relevant.length === 0) return { filtered: items, suppressed: 0 };

  let suppressed = 0;
  const filtered = items.filter(item => {
    for (const m of relevant) {
      if (m.isMatch(item.file)) {
        suppressed++;
        return false;
      }
    }
    return true;
  });

  return { filtered, suppressed };
}

function compileScopedMatchers(scopedSkips: ScopedSkip[], warnings?: string[]) {
  return scopedSkips.map(s => {
    let isMatch: (file: string) => boolean;
    try {
      isMatch = picomatch(s.globs);
    } catch {
      warnings?.push(`Invalid glob pattern ${JSON.stringify(s.globs)} in skip directive — rule will be ignored`);
      isMatch = () => false;
    }
    return {
      isMatch,
      categories: new Set(s.directives.filter(d => d.type === "category").map(d => d.value)),
      sections: new Set(s.directives.filter(d => d.type === "section").map(d => d.value)),
    };
  });
}

/**
 * Collect scoped rules text that applies to a set of changed files.
 */
export function getScopedRulesText(
  scopedRules: ScopedRule[],
  changedFiles: string[],
  warnings?: string[],
): string | undefined {
  if (scopedRules.length === 0 || changedFiles.length === 0) return undefined;

  const parts: string[] = [];
  for (const rule of scopedRules) {
    let isMatch: (file: string) => boolean;
    try {
      isMatch = picomatch(rule.globs);
    } catch {
      warnings?.push(`Invalid glob pattern ${JSON.stringify(rule.globs)} in scoped rule — rule will be ignored`);
      continue;
    }
    if (changedFiles.some(f => isMatch(f))) {
      parts.push(rule.text);
    }
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
}
