import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { Minimatch } from "minimatch";
import { DEFAULT_EXCLUDE_GLOBS, DEFAULT_INCLUDE_GLOBS, MAX_FILE_BYTES } from "../config/allowlist.js";

function isWithinRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function secretPatterns(): Array<[string, RegExp]> {
  return [
    ["OpenAI-style API key", /sk-[A-Za-z0-9_-]{20,}/g],
    ["GitHub token", /gh[pousr]_[A-Za-z0-9_]{20,}/g],
    ["Private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
    ["AWS access key", /AKIA[0-9A-Z]{16}/g]
  ];
}

const SENSITIVE_MUTATION_GLOBS = [
  "**/.ai-bridge/**",
  "**/.git/**",
  "**/.env",
  "**/.env.*",
  "**/*secret*",
  "**/*secrets*",
  "**/*.pem",
  "**/*.key",
  "**/*.p12",
  "**/*.pfx",
];

// Files that decide which commands validation.run executes, or how the package
// manager runs them. An agent that could edit these could turn an approved check
// such as `npm test` into any command it likes.
const COMMAND_DEFINITION_GLOBS = [
  "workspace.json",
  "**/.npmrc",
  "**/.yarnrc",
  "**/.yarnrc.yml",
  "**/.pnpmfile.cjs",
];

const compileGlobs = (globs: readonly string[]) => globs.map((glob) => new Minimatch(glob, { dot: true }));
const readableExcluded = compileGlobs(DEFAULT_EXCLUDE_GLOBS);
const indexableIncluded = compileGlobs(DEFAULT_INCLUDE_GLOBS);
const mutationBlocked = compileGlobs(SENSITIVE_MUTATION_GLOBS);
const commandDefinitionBlocked = compileGlobs(COMMAND_DEFINITION_GLOBS);

function packageScripts(content: string | null): string {
  if (content === null) return "null";
  try {
    const parsed = JSON.parse(content) as { scripts?: unknown };
    return stableStringify(parsed?.scripts ?? null);
  } catch {
    // Unparseable package.json: treat it as a different script set so the edit
    // can't slip through by breaking the JSON.
    return `unparseable:${content}`;
  }
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, inner]) => `${JSON.stringify(key)}:${stableStringify(inner)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export class SecurityService {
  private readonly repoRoot: string;
  private readonly realRepoRoot: string;

  constructor(repoRoot: string) {
    this.repoRoot = path.resolve(repoRoot);
    this.realRepoRoot = realpathSync.native(this.repoRoot);
  }

  resolveRepoPath(inputPath: string): string {
    const normalizedInput = inputPath.replaceAll("\\", "/");
    if (normalizedInput.includes("\0")) {
      throw new Error("Path contains invalid null byte");
    }

    const resolved = path.resolve(this.repoRoot, normalizedInput);
    if (!isWithinRoot(this.repoRoot, resolved)) {
      throw new Error(`Path escapes repository root: ${inputPath}`);
    }

    let existingAncestor = resolved;
    while (!existsSync(existingAncestor)) {
      const parent = path.dirname(existingAncestor);
      if (parent === existingAncestor) break;
      existingAncestor = parent;
    }
    const realAncestor = realpathSync.native(existingAncestor);
    if (!isWithinRoot(this.realRepoRoot, realAncestor)) {
      throw new Error(`Path escapes repository root through a symbolic link: ${inputPath}`);
    }
    if (existsSync(resolved)) {
      const realResolved = realpathSync.native(resolved);
      if (!isWithinRoot(this.realRepoRoot, realResolved)) {
        throw new Error(`Path escapes repository root through a symbolic link: ${inputPath}`);
      }
    }
    return resolved;
  }

  toRepoRelative(absPath: string): string {
    return path.relative(this.repoRoot, absPath).replaceAll("\\", "/");
  }

  assertReadable(relativePath: string, sizeBytes?: number): void {
    const rel = relativePath.replaceAll("\\", "/");
    if (sizeBytes !== undefined && sizeBytes > MAX_FILE_BYTES) {
      throw new Error(`File exceeds ${MAX_FILE_BYTES} byte limit: ${rel}`);
    }
    if (readableExcluded.some((glob) => glob.match(rel))) {
      throw new Error(`Path is excluded by bridge policy: ${rel}`);
    }
  }

  assertSafeMutationPath(relativePath: string): void {
    const rel = relativePath.replaceAll("\\", "/");
    if (mutationBlocked.some((glob) => glob.match(rel))) {
      throw new Error(`Path is blocked from mutation by bridge security policy: ${rel}`);
    }
    if (commandDefinitionBlocked.some((glob) => glob.match(rel)) || this.isExplicitManifest(rel)) {
      throw new Error(`Path defines validation commands and is blocked from mutation: ${rel}. Ask the operator to change it.`);
    }
  }

  /**
   * Allow ordinary package.json edits (dependencies, metadata) but refuse any
   * change to its scripts, because validation.run executes them. `current` and
   * `next` are the file contents, or null when the file is absent.
   */
  assertSafeMutationContent(relativePath: string, current: string | null, next: string | null): void {
    const rel = relativePath.replaceAll("\\", "/");
    if (path.posix.basename(rel) !== "package.json") return;
    if (packageScripts(current) !== packageScripts(next)) {
      throw new Error(`Changing npm scripts is blocked because validation commands run them: ${rel}. Ask the operator to change scripts.`);
    }
  }

  private isExplicitManifest(rel: string): boolean {
    const explicit = process.env.CODEBASE_MCP_WORKSPACE_MANIFEST?.trim();
    if (!explicit) return false;
    const explicitAbs = path.resolve(explicit);
    const candidateAbs = path.resolve(this.repoRoot, rel);
    return explicitAbs === candidateAbs;
  }

  isIndexable(relativePath: string): boolean {
    const rel = relativePath.replaceAll("\\", "/");
    const included = indexableIncluded.some((glob) => glob.match(rel));
    const excluded = readableExcluded.some((glob) => glob.match(rel));
    return included && !excluded;
  }

  scanForSecrets(text: string, _relativePath?: string): string[] {
    return secretPatterns().filter(([, regex]) => regex.test(text)).map(([name]) => name);
  }

  redactSecrets(text: string): string {
    return secretPatterns().reduce((current, [name, regex]) => current.replace(regex, `[redacted ${name}]`), text);
  }

  assertValidId(id: string, context?: string): void {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid ID format${context ? ` for ${context}` : ''}: ${id}. Directory traversal is blocked.`);
    }
  }
}
