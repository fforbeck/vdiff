import { execFileSync } from "child_process";
import { readFileSync, existsSync } from "fs";
import { join, dirname, extname } from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import type { DiffStats } from "../output/types/facts.js";

// Lazy-loaded tree-sitter
let ParserClass: any = null;
let LanguageClass: any = null;
let parserInitialized = false;
let parserInstance: any = null;

const LANGUAGE_MAP: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".py": "python",
  ".go": "go",
  ".java": "java",
  ".rs": "rust",
  ".rb": "ruby",
  ".c": "c",
  ".cpp": "cpp",
  ".cs": "c_sharp",
  ".kt": "kotlin",
  ".swift": "swift",
};

const languageCache = new Map<string, any>();

async function getParser(): Promise<typeof parserInstance> {
  if (parserInstance) return parserInstance;

  if (!parserInitialized) {
    const mod = await import("web-tree-sitter");
    ParserClass = mod.Parser;
    LanguageClass = mod.Language;

    await ParserClass.init();
    parserInitialized = true;
  }

  parserInstance = new ParserClass!();
  return parserInstance;
}

async function loadLanguage(langName: string): Promise<any> {
  if (languageCache.has(langName)) return languageCache.get(langName);

  let wasmDir: string;
  try {
    const req = createRequire(import.meta.url);
    wasmDir = dirname(req.resolve("tree-sitter-wasms/package.json"));
  } catch {
    const here = typeof __dirname !== "undefined"
      ? __dirname
      : dirname(fileURLToPath(import.meta.url));
    wasmDir = join(here, "..", "..", "node_modules", "tree-sitter-wasms");
  }
  const wasmPath = join(wasmDir, "out", `tree-sitter-${langName}.wasm`);

  if (!existsSync(wasmPath)) return null;

  if (!LanguageClass) {
    const mod = await import("web-tree-sitter");
    LanguageClass = mod.Language;
  }
  const language = await LanguageClass.load(wasmPath);
  languageCache.set(langName, language);
  return language;
}

function getLanguageName(filePath: string): string | null {
  const ext = extname(filePath).toLowerCase();
  return LANGUAGE_MAP[ext] ?? null;
}

function getBeforeContent(filePath: string, commitRef?: string): string | null {
  try {
    const ref = commitRef ? `${commitRef}~1` : "HEAD";
    return execFileSync("git", ["show", `${ref}:${filePath}`], {
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
}

function getAfterContent(filePath: string): string | null {
  try {
    if (!existsSync(filePath)) return null;
    return readFileSync(filePath, "utf-8");
  } catch {
    return null;
  }
}

// ── Structural extraction ────────────────────────────────────────────────────

interface ExtractedSymbol {
  name: string;
  kind: "function" | "class" | "variable" | "type";
  signature: string;
  exported: boolean;
  line: number;
  bodyLines?: number;
}

interface ExtractedImport {
  source: string;
  names: string[];
  line: number;
}

interface ErrorHandlingInfo {
  functionName: string;
  tryCatchCount: number;
  throwCount: number;
  line: number;
}

interface FileStructure {
  symbols: ExtractedSymbol[];
  imports: ExtractedImport[];
  errorHandling: ErrorHandlingInfo[];
}

function extractStructure(tree: any, source: string, langName: string): FileStructure {
  const root = tree.rootNode;

  if (langName === "typescript" || langName === "javascript") {
    return extractTSStructure(root, source);
  }
  if (langName === "python") {
    return extractPythonStructure(root, source);
  }

  return { symbols: [], imports: [], errorHandling: [] };
}

function extractTSStructure(root: any, source: string): FileStructure {
  const symbols: ExtractedSymbol[] = [];
  const imports: ExtractedImport[] = [];
  const errorHandling: ErrorHandlingInfo[] = [];

  walkNode(root, (node: any) => {
    // Imports
    if (node.type === "import_statement") {
      const sourceNode = node.childForFieldName("source");
      const src = sourceNode?.text?.replace(/['"]/g, "") ?? "";
      const names: string[] = [];

      for (const child of node.namedChildren) {
        if (child.type === "import_clause" || child.type === "named_imports") {
          walkNode(child, (inner: any) => {
            if (inner.type === "import_specifier" || inner.type === "identifier") {
              if (inner.type === "import_specifier") {
                const nameNode = inner.childForFieldName("name");
                if (nameNode) names.push(nameNode.text);
              } else if (inner.parent?.type === "import_clause") {
                names.push(inner.text);
              }
            }
          });
        }
      }

      imports.push({ source: src, names, line: node.startPosition.row + 1 });
    }

    // Exported functions/classes/variables
    if (node.type === "export_statement") {
      const declaration = node.childForFieldName("declaration") ?? node.namedChildren.find((c: any) =>
        ["function_declaration", "class_declaration", "lexical_declaration",
         "variable_declaration", "type_alias_declaration", "interface_declaration"].includes(c.type)
      );

      if (declaration) {
        extractDeclaration(declaration, true, symbols);
      }
    }

    // Non-exported top-level functions/classes
    if (node.parent?.type === "program" &&
        ["function_declaration", "class_declaration"].includes(node.type) &&
        node.parent?.children?.some((c: any) => c === node)) {
      const isExported = symbols.some(s => s.name === (node.childForFieldName("name")?.text ?? ""));
      if (!isExported) {
        extractDeclaration(node, false, symbols);
      }
    }

    // Error handling inside functions
    if (["function_declaration", "method_definition", "arrow_function"].includes(node.type)) {
      const nameNode = node.childForFieldName("name");
      const name = nameNode?.text ??
        (node.parent?.type === "variable_declarator"
          ? node.parent.childForFieldName("name")?.text
          : null) ?? "<anonymous>";

      let tryCatchCount = 0;
      let throwCount = 0;

      walkNode(node, (inner: any) => {
        if (inner.type === "try_statement") tryCatchCount++;
        if (inner.type === "throw_statement") throwCount++;
      });

      if (tryCatchCount > 0 || throwCount > 0) {
        errorHandling.push({
          functionName: name,
          tryCatchCount,
          throwCount,
          line: node.startPosition.row + 1,
        });
      }
    }
  });

  return { symbols, imports, errorHandling };
}

function extractDeclaration(node: any, exported: boolean, symbols: ExtractedSymbol[]): void {
  const type = node.type;

  if (type === "function_declaration") {
    const name = node.childForFieldName("name")?.text ?? "unknown";
    const params = node.childForFieldName("parameters")?.text ?? "()";
    const returnType = node.childForFieldName("return_type")?.text ?? "";
    const body = node.childForFieldName("body");
    const bodyLines = body ? body.endPosition.row - body.startPosition.row + 1 : undefined;
    symbols.push({
      name,
      kind: "function",
      signature: `${name}${params}${returnType ? `: ${returnType}` : ""}`,
      exported,
      line: node.startPosition.row + 1,
      bodyLines,
    });
  } else if (type === "class_declaration") {
    const name = node.childForFieldName("name")?.text ?? "unknown";
    symbols.push({
      name,
      kind: "class",
      signature: `class ${name}`,
      exported,
      line: node.startPosition.row + 1,
    });
  } else if (type === "lexical_declaration" || type === "variable_declaration") {
    for (const declarator of node.namedChildren) {
      if (declarator.type === "variable_declarator") {
        const name = declarator.childForFieldName("name")?.text ?? "unknown";
        const value = declarator.childForFieldName("value");
        const kind = value && ["arrow_function", "function_expression"].includes(value.type)
          ? "function" as const
          : "variable" as const;

        let signature = name;
        let bodyLines: number | undefined;
        if (kind === "function" && value) {
          const params = value.childForFieldName("parameters")?.text ?? "()";
          const returnType = value.childForFieldName("return_type")?.text ?? "";
          signature = `${name}${params}${returnType ? `: ${returnType}` : ""}`;
          const body = value.childForFieldName("body");
          bodyLines = body ? body.endPosition.row - body.startPosition.row + 1 : undefined;
        }

        symbols.push({ name, kind, signature, exported, line: node.startPosition.row + 1, bodyLines });
      }
    }
  } else if (type === "type_alias_declaration" || type === "interface_declaration") {
    const name = node.childForFieldName("name")?.text ?? "unknown";
    symbols.push({
      name,
      kind: "type",
      signature: `${type === "interface_declaration" ? "interface" : "type"} ${name}`,
      exported,
      line: node.startPosition.row + 1,
    });
  }
}

function extractPythonStructure(root: any, source: string): FileStructure {
  const symbols: ExtractedSymbol[] = [];
  const imports: ExtractedImport[] = [];
  const errorHandling: ErrorHandlingInfo[] = [];

  walkNode(root, (node: any) => {
    if (node.type === "import_statement" || node.type === "import_from_statement") {
      const moduleName = node.childForFieldName("module_name")?.text ?? "";
      const names: string[] = [];
      walkNode(node, (inner: any) => {
        if (inner.type === "dotted_name" && inner.parent === node && inner !== node.childForFieldName("module_name")) {
          names.push(inner.text);
        }
        if (inner.type === "aliased_import") {
          const name = inner.childForFieldName("name")?.text;
          if (name) names.push(name);
        }
      });
      imports.push({ source: moduleName, names, line: node.startPosition.row + 1 });
    }

    if (node.type === "function_definition" && node.parent?.type === "module") {
      const name = node.childForFieldName("name")?.text ?? "unknown";
      const params = node.childForFieldName("parameters")?.text ?? "()";
      const body = node.childForFieldName("body");
      const bodyLines = body ? body.endPosition.row - body.startPosition.row + 1 : undefined;
      symbols.push({
        name,
        kind: "function",
        signature: `def ${name}${params}`,
        exported: !name.startsWith("_"),
        line: node.startPosition.row + 1,
        bodyLines,
      });
    }

    if (node.type === "class_definition" && node.parent?.type === "module") {
      const name = node.childForFieldName("name")?.text ?? "unknown";
      symbols.push({
        name,
        kind: "class",
        signature: `class ${name}`,
        exported: !name.startsWith("_"),
        line: node.startPosition.row + 1,
      });
    }

    if (node.type === "function_definition") {
      const name = node.childForFieldName("name")?.text ?? "<anonymous>";
      let tryCatchCount = 0;
      let throwCount = 0;

      walkNode(node, (inner: any) => {
        if (inner.type === "try_statement") tryCatchCount++;
        if (inner.type === "raise_statement") throwCount++;
      });

      if (tryCatchCount > 0 || throwCount > 0) {
        errorHandling.push({
          functionName: name,
          tryCatchCount,
          throwCount,
          line: node.startPosition.row + 1,
        });
      }
    }
  });

  return { symbols, imports, errorHandling };
}

function walkNode(node: any, callback: (node: any) => void): void {
  callback(node);
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (child) walkNode(child, callback);
  }
}

// ── Comparison ───────────────────────────────────────────────────────────────

export interface BehavioralChange {
  type:
    | "signature_changed"
    | "export_removed"
    | "export_added"
    | "error_handling_removed"
    | "error_handling_added"
    | "new_throw"
    | "throw_removed"
    | "new_cross_module_import"
    | "function_grew"
    | "no_test_co_change";
  file: string;
  symbol?: string;
  detail: string;
  before?: string;
  after?: string;
  isNewFile?: boolean;
}

function getTopLevelDir(importSource: string): string | null {
  if (importSource.startsWith(".")) return null;
  return importSource.split("/")[0];
}

function isNewFile(diff: string, filePath: string): boolean {
  const pattern = `diff --git a/${filePath} b/${filePath}`;
  const idx = diff.indexOf(pattern);
  if (idx === -1) return false;
  const chunk = diff.substring(idx, idx + 500);
  return chunk.includes("new file mode");
}

function isDeletedFile(diff: string, filePath: string): boolean {
  const pattern = `diff --git a/${filePath} b/${filePath}`;
  const idx = diff.indexOf(pattern);
  if (idx === -1) return false;
  const chunk = diff.substring(idx, idx + 500);
  return chunk.includes("deleted file mode");
}

function compareStructures(
  before: FileStructure | null,
  after: FileStructure | null,
  filePath: string,
): BehavioralChange[] {
  const changes: BehavioralChange[] = [];
  if (!before && !after) return changes;

  const beforeSymbols = before?.symbols ?? [];
  const afterSymbols = after?.symbols ?? [];
  const beforeImports = before?.imports ?? [];
  const afterImports = after?.imports ?? [];
  const beforeEH = before?.errorHandling ?? [];
  const afterEH = after?.errorHandling ?? [];

  // Exported signature changes
  const beforeExported = new Map(
    beforeSymbols.filter(s => s.exported).map(s => [s.name, s])
  );
  const afterExported = new Map(
    afterSymbols.filter(s => s.exported).map(s => [s.name, s])
  );

  for (const [name, beforeSym] of beforeExported) {
    const afterSym = afterExported.get(name);
    if (!afterSym) {
      changes.push({
        type: "export_removed",
        file: filePath,
        symbol: name,
        detail: `Exported ${beforeSym.kind} "${name}" was removed`,
        before: beforeSym.signature,
      });
    } else if (beforeSym.signature !== afterSym.signature) {
      changes.push({
        type: "signature_changed",
        file: filePath,
        symbol: name,
        detail: `Exported ${beforeSym.kind} "${name}" signature changed`,
        before: beforeSym.signature,
        after: afterSym.signature,
      });
    }
  }

  for (const [name, afterSym] of afterExported) {
    if (!beforeExported.has(name)) {
      changes.push({
        type: "export_added",
        file: filePath,
        symbol: name,
        detail: `New exported ${afterSym.kind} "${name}"`,
        after: afterSym.signature,
      });
    }
  }

  // Function growth detection
  const GROW_MIN_LINES = 20;
  const GROW_RATIO = 1.5;
  const beforeAllFuncs = new Map(
    beforeSymbols.filter(s => s.kind === "function" && s.bodyLines !== undefined).map(s => [s.name, s])
  );
  for (const afterSym of afterSymbols) {
    if (afterSym.kind !== "function" || afterSym.bodyLines === undefined) continue;
    const beforeSym = beforeAllFuncs.get(afterSym.name);
    if (!beforeSym || beforeSym.bodyLines === undefined) continue;
    const grew = afterSym.bodyLines - beforeSym.bodyLines;
    if (grew >= GROW_MIN_LINES && afterSym.bodyLines >= beforeSym.bodyLines * GROW_RATIO) {
      changes.push({
        type: "function_grew",
        file: filePath,
        symbol: afterSym.name,
        detail: `Function "${afterSym.name}" grew significantly (+${grew} lines)`,
        before: `${beforeSym.bodyLines} lines`,
        after: `${afterSym.bodyLines} lines`,
      });
    }
  }

  // Error handling changes
  const beforeEHMap = new Map(beforeEH.map(e => [e.functionName, e]));
  const afterEHMap = new Map(afterEH.map(e => [e.functionName, e]));

  for (const [funcName, beforeInfo] of beforeEHMap) {
    const afterInfo = afterEHMap.get(funcName);
    if (!afterInfo || afterInfo.tryCatchCount < beforeInfo.tryCatchCount) {
      changes.push({
        type: "error_handling_removed",
        file: filePath,
        symbol: funcName,
        detail: `Error handling (try/catch) reduced in "${funcName}"`,
        before: `${beforeInfo.tryCatchCount} try/catch block(s)`,
        after: afterInfo ? `${afterInfo.tryCatchCount} try/catch block(s)` : "0 try/catch blocks",
      });
    }
    if (afterInfo && afterInfo.throwCount < beforeInfo.throwCount) {
      changes.push({
        type: "throw_removed",
        file: filePath,
        symbol: funcName,
        detail: `Throw statement(s) removed from "${funcName}"`,
        before: `${beforeInfo.throwCount} throw(s)`,
        after: `${afterInfo.throwCount} throw(s)`,
      });
    }
  }

  for (const [funcName, afterInfo] of afterEHMap) {
    const beforeInfo = beforeEHMap.get(funcName);
    if (!beforeInfo && afterInfo.tryCatchCount > 0) {
      changes.push({
        type: "error_handling_added",
        file: filePath,
        symbol: funcName,
        detail: `Error handling (try/catch) added to "${funcName}"`,
        after: `${afterInfo.tryCatchCount} try/catch block(s)`,
      });
    }
    if ((!beforeInfo && afterInfo.throwCount > 0) ||
        (beforeInfo && afterInfo.throwCount > beforeInfo.throwCount)) {
      changes.push({
        type: "new_throw",
        file: filePath,
        symbol: funcName,
        detail: `New throw statement(s) in "${funcName}"`,
        after: `${afterInfo.throwCount} throw(s)`,
      });
    }
  }

  // Cross-module import changes
  const beforeSources = new Set(beforeImports.map(i => i.source));
  for (const imp of afterImports) {
    if (!beforeSources.has(imp.source)) {
      const dir = getTopLevelDir(imp.source);
      if (dir) {
        changes.push({
          type: "new_cross_module_import",
          file: filePath,
          detail: `New external import: "${imp.source}"`,
          after: imp.names.length > 0 ? imp.names.join(", ") : "*",
        });
      }
    }
  }

  return changes;
}

// ── Public API ────────────────────────────────────────────────────────────────

export async function detectBehavioralChanges(
  diff: string,
  stats: DiffStats,
  commitRef?: string,
): Promise<BehavioralChange[]> {
  const allChanges: BehavioralChange[] = [];

  const parsableFiles = stats.files.filter(f => getLanguageName(f) !== null);
  if (parsableFiles.length === 0) return allChanges;

  let parser: any;
  try {
    parser = await getParser();
  } catch {
    return allChanges;
  }

  for (const filePath of parsableFiles) {
    try {
      const langName = getLanguageName(filePath)!;
      const language = await loadLanguage(langName);
      if (!language) continue;

      parser.setLanguage(language);

      const isNew = isNewFile(diff, filePath);
      const isDeleted = isDeletedFile(diff, filePath);

      let beforeStructure: FileStructure | null = null;
      let afterStructure: FileStructure | null = null;

      if (!isNew) {
        const beforeContent = getBeforeContent(filePath, commitRef);
        if (beforeContent) {
          const tree = parser.parse(beforeContent);
          if (tree) {
            beforeStructure = extractStructure(tree, beforeContent, langName);
            tree.delete();
          }
        }
      }

      if (!isDeleted) {
        const afterContent = getAfterContent(filePath);
        if (afterContent) {
          const tree = parser.parse(afterContent);
          if (tree) {
            afterStructure = extractStructure(tree, afterContent, langName);
            tree.delete();
          }
        }
      }

      const fileChanges = compareStructures(beforeStructure, afterStructure, filePath);
      if (isNew) {
        for (const change of fileChanges) change.isNewFile = true;
      }
      allChanges.push(...fileChanges);
    } catch {
      // Fail open: skip files that can't be parsed
      continue;
    }
  }

  return allChanges;
}

const TEST_PATTERNS = [
  /\.test\.\w+$/,
  /\.spec\.\w+$/,
  /_test\.\w+$/,
  /\/test\/.*\.\w+$/,
  /\/tests\/.*\.\w+$/,
  /\/__tests__\/.*\.\w+$/,
];

const SOURCE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".py", ".go", ".java", ".rs", ".rb",
  ".c", ".cpp", ".cs", ".kt", ".swift",
]);

function isTestFile(filePath: string): boolean {
  return TEST_PATTERNS.some(p => p.test(filePath));
}

function isSourceFile(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase();
  return SOURCE_EXTENSIONS.has(ext) && !isTestFile(filePath);
}

function getBaseName(filePath: string): string {
  const base = filePath.replace(/\.\w+$/, "");
  return base
    .replace(/\.test$/, "")
    .replace(/\.spec$/, "")
    .replace(/_test$/, "");
}

export function detectTestCoChanges(changedFiles: string[]): BehavioralChange[] {
  const changes: BehavioralChange[] = [];
  const testFiles = new Set(changedFiles.filter(isTestFile));
  const sourceFiles = changedFiles.filter(isSourceFile);

  if (sourceFiles.length === 0) return changes;

  const testBases = new Set([...testFiles].map(getBaseName));

  for (const file of sourceFiles) {
    const base = getBaseName(file);
    const hasMatchingTest = testBases.has(base);
    if (!hasMatchingTest) {
      changes.push({
        type: "no_test_co_change",
        file,
        detail: `Source file changed without a corresponding test file in this diff`,
      });
    }
  }

  return changes;
}

export function formatBehavioralChangesForLLM(changes: BehavioralChange[]): string {
  if (changes.length === 0) return "";

  let formatted = "\n## Behavioral Changes (AST-detected, deterministic)\n\n";

  for (const change of changes) {
    formatted += `- **${change.file}**`;
    if (change.symbol) formatted += ` — \`${change.symbol}\``;
    formatted += `: ${change.detail}`;
    if (change.before && change.after) {
      formatted += ` (was: \`${change.before}\`, now: \`${change.after}\`)`;
    } else if (change.before) {
      formatted += ` (was: \`${change.before}\`)`;
    } else if (change.after) {
      formatted += ` (now: \`${change.after}\`)`;
    }
    formatted += "\n";
  }

  return formatted;
}
