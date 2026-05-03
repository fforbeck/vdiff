import { readFileSync, existsSync } from "fs";
import { parseDiffStats } from "./diff.js";

export interface FileContext {
  path: string;
  content: string;
}

export function loadChangedFiles(diff: string): FileContext[] {
  const stats = parseDiffStats(diff);
  const files: FileContext[] = [];

  for (const filePath of stats.files) {
    if (existsSync(filePath)) {
      try {
        const content = readFileSync(filePath, "utf-8");
        files.push({ path: filePath, content });
      } catch {
        // Skip files that can't be read (binary, permissions, etc.)
      }
    }
  }

  return files;
}

export function loadDocs(docPaths: string[]): FileContext[] {
  const docs: FileContext[] = [];

  for (const docPath of docPaths) {
    if (!existsSync(docPath)) {
      console.error(`Warning: Doc file not found: ${docPath}`);
      continue;
    }

    try {
      const raw = readFileSync(docPath, "utf-8");
      docs.push({ path: docPath, content: cleanSpecContent(raw) });
    } catch {
      console.error(`Warning: Could not read doc file: ${docPath}`);
    }
  }

  return docs;
}

export function cleanSpecContent(content: string): string {
  let cleaned = content;

  // Strip YAML frontmatter (must be at start of file)
  cleaned = cleaned.replace(/^---\n[\s\S]*?\n---\n?/, "");

  // Protect code blocks: split by fenced code, only clean non-code segments
  const parts = cleaned.split(/(```[\s\S]*?```)/g);
  cleaned = parts.map((part, i) => {
    if (i % 2 === 1) return part;
    return cleanMarkdownSegment(part);
  }).join("");

  // Collapse 3+ blank lines to one (across the whole content)
  cleaned = cleaned.replace(/\n{3,}/g, "\n\n");

  return cleaned.trim();
}

function cleanMarkdownSegment(segment: string): string {
  let cleaned = segment;

  // Strip HTML comments (single and multi-line)
  cleaned = cleaned.replace(/<!--[\s\S]*?-->/g, "");

  // Strip image references: ![alt](url) → alt (handles parentheses in URLs)
  cleaned = cleaned.replace(/!\[([^\]]*)\]\([^()]*(?:\([^()]*\))*[^()]*\)/g, "$1");

  // Simplify markdown links: [text](url) → text (handles parentheses in URLs)
  cleaned = cleaned.replace(/\[([^\]]+)\]\([^()]*(?:\([^()]*\))*[^()]*\)/g, "$1");

  // Remove horizontal rules (---, ***, ___)
  cleaned = cleaned.replace(/^[ \t]*[-*_]{3,}[ \t]*$/gm, "");

  // Remove table separator rows (|---|---|)
  cleaned = cleaned.replace(/^\|[\s\-:|]+\|$/gm, "");

  return cleaned;
}

export function filterDiffByPath(diff: string, pathPattern: string): string {
  const lines = diff.split("\n");
  const result: string[] = [];
  let includeCurrentFile = false;
  const pattern = globToRegex(pathPattern);

  for (const line of lines) {
    if (line.startsWith("diff --git")) {
      const match = line.match(/diff --git a\/(.*) b\/(.*)/);
      if (match) {
        includeCurrentFile = pattern.test(match[2]);
      }
    }

    if (includeCurrentFile) {
      result.push(line);
    }
  }

  return result.join("\n");
}

function globToRegex(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "{{GLOBSTAR}}")
    .replace(/\*/g, "[^/]*")
    .replace(/{{GLOBSTAR}}/g, ".*")
    .replace(/\?/g, "[^/]");
  
  return new RegExp(`^${escaped}$`);
}

export function formatContextForLLM(files: FileContext[], label: string): string {
  if (files.length === 0) return "";

  let formatted = `\n## ${label}\n\n`;

  for (const file of files) {
    const truncated = truncateFileContent(file.content, 500);
    formatted += `### ${file.path}\n`;
    formatted += "```\n";
    formatted += truncated;
    formatted += "\n```\n\n";
  }

  return formatted;
}

function truncateFileContent(content: string, maxLines: number): string {
  const lines = content.split("\n");
  if (lines.length <= maxLines) {
    return content;
  }

  const head = lines.slice(0, maxLines).join("\n");
  return head + `\n\n... (${lines.length - maxLines} more lines truncated)`;
}
