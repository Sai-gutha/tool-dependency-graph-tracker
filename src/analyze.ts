import "dotenv/config";
import { readFile, writeFile, mkdir } from "fs/promises";

// ── LLM client ───────────────────────────────────────────────────────────────

const GROQ_BASE = "https://api.groq.com/openai/v1";
const OPENROUTER_BASE = "https://openrouter.ai/api/v1";
interface OpenAIResponse { choices: Array<{ message: { content: string } }> }

async function callLLM(system: string, user: string): Promise<string> {
  let baseURL: string, apiKey: string, model: string;
  if (process.env.GROQ_API_KEY) {
    baseURL = GROQ_BASE; apiKey = process.env.GROQ_API_KEY; model = "llama-3.3-70b-versatile";
  } else if (process.env.OPENROUTER_API_KEY) {
    baseURL = OPENROUTER_BASE; apiKey = process.env.OPENROUTER_API_KEY; model = "anthropic/claude-sonnet-4-6";
  } else throw new Error("No LLM API key found in .env");

  for (let attempt = 0; attempt < 8; attempt++) {
    const res = await fetch(`${baseURL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: 1024, temperature: 0.1 }),
    });
    if (res.status === 429 || res.status === 413) {
      const errText = await res.text();
      const match = errText.match(/try again in ([0-9.]+)s/i);
      const wait = match ? Math.ceil(parseFloat(match[1])) + 3 : 65;
      console.log(`    ⏳ Rate limited — waiting ${wait}s...`);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    if (!res.ok) throw new Error(`LLM error ${res.status}: ${await res.text()}`);
    const data = await res.json() as OpenAIResponse;
    return data.choices[0]?.message?.content ?? "";
  }
  throw new Error("Exceeded max retries");
}

// ── Raw Composio tool shape ──────────────────────────────────────────────────

interface RawParam {
  type?: string;
  description?: string;
  title?: string;
  examples?: string[];
}

interface RawTool {
  slug: string;           // e.g. "GOOGLESUPER_ACL_DELETE"
  name: string;           // e.g. "Delete ACL Rule"
  description?: string;
  inputParameters?: {
    type?: string;
    properties?: Record<string, RawParam>;
    required?: string[];
  };
}

interface ToolSummary {
  slug: string;
  name: string;
  description: string;
  requiredParams: Array<{ name: string; type: string; description: string }>;
}

interface GraphNode {
  id: string; label: string; toolkit: string; description: string; requiredParams: string[];
}
interface GraphEdge { from: string; to: string; param: string; reason: string; }
interface DependencyGraph { nodes: GraphNode[]; edges: GraphEdge[]; generatedAt: string; }

// ── Pattern-based dependency detection ──────────────────────────────────────

// Detect if a param is likely an entity identifier (not user-typed text)
function isLikelyEntityId(paramName: string, paramDesc: string): boolean {
  if (/(_id|Id)$/.test(paramName)) return true;
  if (/(_number|Number)$/.test(paramName)) return true;
  if (/\bsha\b/i.test(paramName)) return true;
  if (/\bslug\b/i.test(paramName)) return true;
  if (/\b(unique identifier|the id of|the identifier|use .+ to (retrieve|find|get|list))/i.test(paramDesc)) return true;
  return false;
}

// Extract explicit tool slug references from parameter descriptions
// e.g. "use GOOGLECALENDAR_LIST_ACL_RULES to find valid IDs"
function extractExplicitRefs(desc: string, validSlugs: Set<string>): string[] {
  const refs: string[] = [];
  // Match UPPERCASE_WITH_UNDERSCORES patterns that look like tool slugs
  const matches = desc.matchAll(/\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+){2,})\b/g);
  for (const m of matches) {
    const candidate = m[1]!;
    if (validSlugs.has(candidate)) refs.push(candidate);
  }
  return refs;
}

// Extract entity keyword from param name for slug-pattern matching
function entityFragment(paramName: string): string {
  const idMatch = paramName.match(/^(.+)_id$/i) ?? paramName.match(/^(.+)Id$/);
  if (idMatch) return idMatch[1]!;
  const numMatch = paramName.match(/^(.+)_number$/i) ?? paramName.match(/^(.+)Number$/);
  if (numMatch) return numMatch[1]!;
  if (/sha/i.test(paramName)) return "commit";
  if (/slug/i.test(paramName)) return paramName.replace(/(_?slug)$/i, "");
  return paramName;
}

// Aliases to expand fragment → additional search keywords
const ALIASES: Record<string, string[]> = {
  PULL: ["PULL_REQUEST", "PULLREQUEST", "PR"],
  PR: ["PULL_REQUEST", "PULLREQUEST", "PULL"],
  ACL: ["ACL"],
  LABEL: ["LABEL"],
  RELEASE: ["RELEASE"],
  WORKFLOW: ["WORKFLOW"],
  GIST: ["GIST"],
  ORG: ["ORGANIZATION", "ORG"],
  TEAM: ["TEAM"],
  MILESTONE: ["MILESTONE"],
  ENVIRONMENT: ["ENVIRONMENT"],
  ARTIFACT: ["ARTIFACT"],
  DEPLOY: ["DEPLOYMENT"],
  COMMIT: ["COMMIT"],
  BRANCH: ["BRANCH"],
  COLLAB: ["COLLABORATOR"],
  CALENDAR: ["CALENDAR"],
  MSG: ["MESSAGE"],
  DOC: ["DOCUMENT"],
  FILE: ["FILE", "DRIVE"],
  SPREADSHEET: ["SPREADSHEET"],
  SHEET: ["SHEET"],
  EVENT: ["EVENT"],
};

function keywordsForFragment(fragment: string): string[] {
  const up = fragment.toUpperCase().replace(/[-\s]/g, "_");
  return [up, ...(ALIASES[up] ?? [])];
}

// Regex: slug contains a "getter" action segment
const GETTER_RE = /_(LIST|GET|FETCH|SEARCH|FIND)(_|$)/i;

function findProvidersBySlugPattern(fragment: string, allSlugs: string[]): string[] {
  const keywords = keywordsForFragment(fragment);
  return allSlugs.filter((slug) => {
    const up = slug.toUpperCase();
    return GETTER_RE.test(slug) && keywords.some((kw) => up.includes(kw));
  });
}

// ── LLM fallback ─────────────────────────────────────────────────────────────

async function llmFallback(
  toolSlug: string,
  paramName: string,
  paramDesc: string,
  paramType: string,
  candidateSlugs: string[],
): Promise<string | null> {
  if (candidateSlugs.length === 0) return null;
  const list = candidateSlugs.slice(0, 50).join(", ");
  const system = `Identify tool dependencies. Reply with JSON only: {"providedBy":"SLUG"} or {"providedBy":null}`;
  const user = `Tool "${toolSlug}" requires param "${paramName}" (${paramType}): "${paramDesc.slice(0, 100)}".
Which tool most likely provides this value? Only answer if it CANNOT be typed by a user.
Options: ${list}`;
  try {
    const text = await callLLM(system, user);
    const m = text.match(/\{[\s\S]*?\}/);
    if (!m) return null;
    const p = JSON.parse(m[0]) as { providedBy: string | null };
    return p.providedBy ?? null;
  } catch { return null; }
}

// ── Main ─────────────────────────────────────────────────────────────────────

function summarize(tool: RawTool): ToolSummary {
  const props = tool.inputParameters?.properties ?? {};
  const required = new Set(tool.inputParameters?.required ?? []);
  return {
    slug: tool.slug,
    name: tool.name,
    description: tool.description ?? "",
    requiredParams: Object.entries(props)
      .filter(([n]) => required.has(n))
      .map(([n, s]) => ({ name: n, type: s.type ?? "string", description: s.description ?? "" })),
  };
}

async function buildEdges(tools: ToolSummary[], toolkit: string): Promise<GraphEdge[]> {
  const allSlugs = tools.map((t) => t.slug);
  const validSlugs = new Set(allSlugs);
  const allGetterSlugs = allSlugs.filter((s) => GETTER_RE.test(s));
  const edges: GraphEdge[] = [];
  let llmCalls = 0;

  for (const tool of tools) {
    for (const param of tool.requiredParams) {
      // 1. Check explicit slug references in description
      const explicit = extractExplicitRefs(param.description, validSlugs);
      if (explicit.length > 0) {
        const best = explicit[0]!;
        edges.push({ from: best, to: tool.slug, param: param.name, reason: `Description explicitly references ${best}` });
        continue;
      }

      // 2. Pattern-based: only for likely entity IDs
      if (!isLikelyEntityId(param.name, param.description)) continue;

      const fragment = entityFragment(param.name);
      let providers = findProvidersBySlugPattern(fragment, allSlugs);

      // 3. LLM fallback when pattern finds nothing
      if (providers.length === 0) {
        llmCalls++;
        const suggested = await llmFallback(tool.slug, param.name, param.description, param.type, allGetterSlugs);
        if (suggested && validSlugs.has(suggested)) providers = [suggested];
      }

      if (providers.length === 0) continue;

      // Pick the most specific provider (longest slug = more specific name)
      const best = providers.sort((a, b) => b.length - a.length)[0]!;
      edges.push({ from: best, to: tool.slug, param: param.name, reason: `${best} provides the ${param.name} needed by ${tool.slug}` });
    }
  }

  if (llmCalls > 0) console.log(`  (${llmCalls} LLM fallback calls for ${toolkit})`);
  return edges;
}

console.log("Loading tool schemas...");
const rawGoogle: RawTool[] = JSON.parse(await readFile("data/googlesuper_tools.json", "utf-8"));
const rawGithub: RawTool[] = JSON.parse(await readFile("data/github_tools.json", "utf-8"));

const googleTools = rawGoogle.map(summarize);
const githubTools = rawGithub.map(summarize);
console.log(`  googlesuper: ${googleTools.length} tools  |  github: ${githubTools.length} tools`);

console.log("Analyzing dependencies...");
const [googleEdges, githubEdges] = await Promise.all([
  buildEdges(googleTools, "googlesuper"),
  buildEdges(githubTools, "github"),
]);

// Deduplicate
const seen = new Set<string>();
const edges = [...googleEdges, ...githubEdges].filter((e) => {
  const key = `${e.from}→${e.to}:${e.param}`;
  if (seen.has(key)) return false;
  seen.add(key); return true;
});

// Build node map
const toolkitMap = new Map<string, string>();
for (const t of googleTools) toolkitMap.set(t.slug, "googlesuper");
for (const t of githubTools) toolkitMap.set(t.slug, "github");

const nameMap = new Map<string, string>();
for (const t of [...googleTools, ...githubTools]) nameMap.set(t.slug, t.name);

const nodes: GraphNode[] = [...googleTools, ...githubTools].map((t) => ({
  id: t.slug,
  label: t.name,
  toolkit: toolkitMap.get(t.slug) ?? "unknown",
  description: t.description,
  requiredParams: t.requiredParams.map((p) => p.name),
}));

const graph: DependencyGraph = { nodes, edges, generatedAt: new Date().toISOString() };

await mkdir("data", { recursive: true });
await writeFile("data/graph.json", JSON.stringify(graph, null, 2));

console.log(`\nDone:`);
console.log(`  ${nodes.length} nodes`);
console.log(`  ${edges.length} edges`);

// Quick summary
const byParam: Record<string, number> = {};
for (const e of edges) byParam[e.param] = (byParam[e.param] ?? 0) + 1;
const topParams = Object.entries(byParam).sort((a, b) => b[1] - a[1]).slice(0, 10);
console.log(`\nTop dependency params:`);
for (const [p, c] of topParams) console.log(`  ${p}: ${c} tools depend on it`);
console.log(`\nSaved to data/graph.json`);
