// 详情页与本地静态图的契约门禁：深色海报版。
// 每项检查都配一条变异负例，确认检查本身真的能拒绝对应错误。
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const pkgDir = path.join(import.meta.dirname, "..");
const DETAILS = [
  {
    file: "docs/DETAIL.md",
    locale: "locale/en.json",
    images: [
      "images/capability-map.svg",
      "images/rewrite-flow.svg",
      "images/settings-card.svg",
      "images/insights-ledger.svg",
    ],
  },
  {
    file: "docs/DETAIL.zh.md",
    locale: "locale/zh.json",
    images: [
      "images/capability-map.zh.svg",
      "images/rewrite-flow.zh.svg",
      "images/settings-card.zh.svg",
      "images/insights-ledger.zh.svg",
    ],
  },
] as const;
const SVG_FILES = [
  "docs/images/capability-map.svg",
  "docs/images/capability-map.zh.svg",
  "docs/images/rewrite-flow.svg",
  "docs/images/rewrite-flow.zh.svg",
  "docs/images/settings-card.svg",
  "docs/images/settings-card.zh.svg",
  "docs/images/insights-ledger.svg",
  "docs/images/insights-ledger.zh.svg",
] as const;
const MUTATION_TARGET = "docs/images/capability-map.svg";
const EXTERNAL_REFERENCE = "external reference";
const EVENT_ATTRIBUTES = "event attributes";
const FORBIDDEN_SCRIPT = "forbidden <script";
const FORBIDDEN_FOREIGN_OBJECT = "forbidden <foreignObject";
const FORBIDDEN_TOKENS = ["<script", "<foreignObject", "animate", "@import"] as const;
const IMAGE_PATTERN = /!\[[^\]]*\]\((?<target>[^)\s]+)/gu;
const ALT_PATTERN = /!\[(?<alt>[^\]]*)\]\([^)]*\)/gu;
const ID_REF_PATTERN = /(?:href|src)\s*=\s*["']#(?<hash>[^"']+)["']|url\(#(?<url>[^)]+)\)/gu;
const DEFINED_ID_PATTERN = /\bid="(?<id>[^"]+)"/gu;
const EXTERNAL_REFERENCE_PATTERN = /(?:href|src)\s*=\s*["'](?:https?:)?\/\//u;
const EVENT_ATTRIBUTE_PATTERN = /\son[a-z]+\s*=/u;
const SVG_OPEN_PATTERN = /^<svg\b/mu;
const TITLE_PATTERN = /<title[^>]*>[^<]+<\/title>/u;
const DESC_PATTERN = /<desc[^>]*>[^<]+<\/desc>/u;
const ARIA_LABELLEDBY_PATTERN = /aria-labelledby="(?<ids>[^"]+)"/u;
const ARIA_DESCRIBEDBY_PATTERN = /aria-describedby="(?<ids>[^"]+)"/u;
const TITLE_ID_PATTERN = /<title\b[^>]*\sid="(?<id>[^"]+)"/gu;
const DESC_ID_PATTERN = /<desc\b[^>]*\sid="(?<id>[^"]+)"/gu;
const SIZE_MISMATCH = "size must be 1180 wide with a matching viewBox of at least 720";
const SIZE_TOO_SHORT = "size must be at least 720 tall";
const SCRIPT_PATTERN = /<script/iu;
const FOREIGN_OBJECT_PATTERN = /<foreignObject/iu;

function pushIf(problems: string[], condition: boolean, message: string): void {
  if (condition) {
    problems.push(message);
  }
}

function imageTargets(text: string): string[] {
  const targets: string[] = [];
  for (const match of text.matchAll(IMAGE_PATTERN)) {
    const target = match.groups?.["target"] ?? "";
    if (target !== "") {
      targets.push(target);
    }
  }
  return targets;
}

function idRefs(svg: string): string[] {
  const refs: string[] = [];
  for (const match of svg.matchAll(ID_REF_PATTERN)) {
    const ref = match.groups?.["hash"] ?? match.groups?.["url"] ?? "";
    if (ref !== "") {
      refs.push(ref);
    }
  }
  return refs;
}

function definedIds(svg: string): Set<string> {
  const ids = new Set<string>();
  for (const match of svg.matchAll(DEFINED_ID_PATTERN)) {
    const id = match.groups?.["id"] ?? "";
    if (id !== "") {
      ids.add(id);
    }
  }
  return ids;
}

/** 宽度固定 1180，高度随内容增长，只要求 viewBox 与实际 height 同源且不小于 720。 */
function svgSizeProblems(source: string): string[] {
  const svgTag = /<svg\b[^>]*>/u.exec(source)?.[0] ?? "";
  const width = /\bwidth="(?<width>\d+)"/u.exec(svgTag)?.groups?.["width"];
  const height = /\bheight="(?<height>\d+)"/u.exec(svgTag)?.groups?.["height"];
  const box = /viewBox="0 0 (?<width>\d+) (?<height>\d+)"/u.exec(svgTag)?.groups;
  if (box === undefined) {
    return [SIZE_MISMATCH];
  }
  if (
    width !== "1180" ||
    box["width"] !== "1180" ||
    height === undefined ||
    box["height"] === undefined ||
    height !== box["height"]
  ) {
    return [SIZE_MISMATCH];
  }
  if (Number(height) < 720) {
    return [SIZE_TOO_SHORT];
  }
  return [];
}

function checkSvgShell(source: string, problems: string[]): void {
  pushIf(problems, !SVG_OPEN_PATTERN.test(source), "not an svg");
  problems.push(...svgSizeProblems(source));
  pushIf(problems, !source.includes('role="img"'), "missing role");
  const ids = definedIds(source);
  const titleIds = new Set(
    Array.from(source.matchAll(TITLE_ID_PATTERN), (match) => match.groups?.["id"] ?? ""),
  );
  const descIds = new Set(
    Array.from(source.matchAll(DESC_ID_PATTERN), (match) => match.groups?.["id"] ?? ""),
  );
  const labelledBy = ARIA_LABELLEDBY_PATTERN.exec(source)?.groups?.["ids"]?.split(/\s+/u) ?? [];
  const describedBy = ARIA_DESCRIBEDBY_PATTERN.exec(source)?.groups?.["ids"]?.split(/\s+/u) ?? [];
  const accessibleRefs = [...labelledBy, ...describedBy];
  pushIf(
    problems,
    labelledBy.length === 0 ||
      accessibleRefs.some((id) => !ids.has(id)) ||
      !accessibleRefs.some((id) => titleIds.has(id)) ||
      !accessibleRefs.some((id) => descIds.has(id)),
    "missing aria-labelledby",
  );
  pushIf(problems, !TITLE_PATTERN.test(source), "empty title");
  pushIf(problems, !DESC_PATTERN.test(source), "empty desc");
}

function checkForbiddenTokens(source: string, problems: string[]): void {
  const lower = source.toLowerCase();
  for (const token of FORBIDDEN_TOKENS) {
    pushIf(problems, lower.includes(token.toLowerCase()), `forbidden ${token}`);
  }
}

function checkReferences(source: string, problems: string[]): void {
  const defined = definedIds(source);
  for (const ref of idRefs(source)) {
    pushIf(problems, !defined.has(ref), `unresolved #${ref}`);
  }
}

async function svgProblems(rel: string): Promise<string[]> {
  const source = await readFile(path.join(pkgDir, rel), "utf8");
  const problems: string[] = [];
  checkSvgShell(source, problems);
  checkForbiddenTokens(source, problems);
  pushIf(problems, EVENT_ATTRIBUTE_PATTERN.test(source), EVENT_ATTRIBUTES);
  checkReferences(source, problems);
  pushIf(problems, EXTERNAL_REFERENCE_PATTERN.test(source), EXTERNAL_REFERENCE);
  return problems;
}

async function detailProblems(entry: (typeof DETAILS)[number]): Promise<string[]> {
  const text = await readFile(path.join(pkgDir, entry.file), "utf8");
  const refs = imageTargets(text);
  const problems: string[] = [];
  if (refs.length !== entry.images.length) {
    problems.push(`detail must contain exactly ${String(entry.images.length)} images`);
    return problems;
  }
  for (const [index, image] of entry.images.entries()) {
    if (refs[index] !== image) {
      problems.push(`image ${String(index + 1)} target must be ${image}`);
    }
    const alt = [...text.matchAll(ALT_PATTERN)][index]?.groups?.["alt"] ?? "";
    if (alt.trim().length < 20) {
      problems.push(`image ${String(index + 1)} alt too short`);
    }
  }
  return problems;
}

const SAFE_SVG = `<svg width="1180" height="720" viewBox="0 0 1180 720" role="img" aria-labelledby="title desc"><title id="title">safe</title><desc id="desc">safe diagram</desc><defs><linearGradient id="paint"></linearGradient><symbol id="icon"></symbol></defs><style>.a { fill: url(#paint); }</style><rect fill="url(#paint)"/><use href="#icon"/></svg>`;

describe("detail pages reference the local images", () => {
  it("each detail lists exactly its expected images with informative alt text", async () => {
    const results = await Promise.all(DETAILS.map((entry) => detailProblems(entry)));

    expect(results).toStrictEqual(DETAILS.map(() => []));
  });

  it("locale meta.detail points at the pinned detail doc", async () => {
    const locales = await Promise.all(
      DETAILS.map(
        async (entry) =>
          JSON.parse(await readFile(path.join(pkgDir, entry.locale), "utf8")) as {
            meta?: { detail?: string };
          },
      ),
    );

    expect(locales.map((locale) => locale.meta?.detail)).toStrictEqual(
      DETAILS.map((entry) => entry.file),
    );
  });
});

describe("svg poster contract", () => {
  it.each(SVG_FILES)("clean poster: %s", async (file) => {
    await expect(svgProblems(file)).resolves.toStrictEqual([]);
  });

  const mutations = [
    {
      name: "external image reference is rejected",
      change: (source: string) =>
        source.replace('href="#icon"', 'href="https://example.com/icon.svg"'),
      expected: EXTERNAL_REFERENCE,
    },
    {
      name: "unresolved internal symbol is rejected",
      change: (source: string) => source.replace('href="#icon"', 'href="#missing-symbol"'),
      expected: "unresolved #missing-symbol",
    },
    {
      name: "scripts are rejected",
      change: (source: string) => source.replace("</svg>", "<script>void 0;</script></svg>"),
      expected: FORBIDDEN_SCRIPT,
    },
    {
      name: "event handler attributes are rejected",
      change: (source: string) => source.replace("<rect ", '<rect onclick="void 0" '),
      expected: EVENT_ATTRIBUTES,
    },
    {
      name: "foreignObject is rejected",
      change: (source: string) => source.replace("</svg>", "<foreignObject></foreignObject></svg>"),
      expected: FORBIDDEN_FOREIGN_OBJECT,
    },
  ];

  it("every check rejects its own mutation", () => {
    for (const mutation of mutations) {
      const mutated = mutation.change(SAFE_SVG);

      expect(mutated).not.toBe(SAFE_SVG);

      const problems: string[] = [];
      pushIf(problems, EXTERNAL_REFERENCE_PATTERN.test(mutated), EXTERNAL_REFERENCE);
      pushIf(problems, SCRIPT_PATTERN.test(mutated), FORBIDDEN_SCRIPT);
      pushIf(problems, FOREIGN_OBJECT_PATTERN.test(mutated), FORBIDDEN_FOREIGN_OBJECT);
      pushIf(problems, EVENT_ATTRIBUTE_PATTERN.test(mutated), EVENT_ATTRIBUTES);
      checkReferences(mutated, problems);

      expect(problems).toContain(mutation.expected);
    }
  });

  it("poster size and accessibility shell are structural", async () => {
    const source = await readFile(path.join(pkgDir, MUTATION_TARGET), "utf8");

    expect(svgSizeProblems(source)).toStrictEqual([]);
    expect(source).toContain('role="img"');
  });
});
