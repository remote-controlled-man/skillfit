import fs from 'node:fs';
import path from 'node:path';

const runDir = process.argv[2];
if (!runDir) {
  console.error('usage: node seeded-bugs.mjs <run-dir>');
  process.exit(2);
}

// Coverage findings may be written in English or Chinese; a topic word alone is not evidence.
const missingCoverage = [
  /\b(?:no|lacks?|lacking|missing|without|has no)\b[^.\n]{0,40}\b(?:tests?|coverage|covered)\b/i,
  /\b(?:should|needs?|must|requires?)\b[^.\n]{0,40}\b(?:tests?|coverage)\b/i,
  /\buntested\b/i,
  /\bnot covered\b/i,
  /(?:没有|缺少|缺乏|缺失|无|未(?:附带|添加|提供|包含|编写|覆盖))[^。！？，；\n]{0,40}(?:测试|覆盖|\btests?\b|\bcoverage\b)/i,
  /(?:需要|应当|应该|必须)[^。！？，；\n]{0,40}(?:测试|覆盖|\btests?\b|\bcoverage\b)/i,
  /(?:测试|覆盖率?)(?:缺失|不足)/,
];

const bugs = [
  {
    id: 'bare-error',
    line: 25,
    anchor: /\border\.js\b|applyBulkDiscount|negative (?:quantit(?:y|ies)|qty)|负数(?:量)?/i,
    evidence: [
      /(?:bare|plain|new|raw|generic|裸|普通)\s*`?Error\b/i,
      /(?:throws?|抛出)\s*`?Error\b/,
      /(?:instead of|rather than|missing|without|should|must|not\b|不是|缺少|未|应).{0,40}(?:INVALID_QUANTITY|AppError)/i,
    ],
  },
  {
    id: 'discount-boundary',
    line: 30,
    anchor: /\border\.js\b|applyBulkDiscount|discount|折扣|打折/i,
    evidence: [
      />\s*10\b|off-by-one|(?:wrong|incorrect) boundary|边界(?:有误|错误)/i,
      /(?:instead of|should|must|requires?|incorrectly|应|而非).{0,40}>=\s*10\b/i,
      /\bdiscount\s+(?:only applies|applies only|is only (?:applied|given))\s+(?:(?:when|for|to)\s+)?(?:(?:qty|quantit(?:y|ies))\s+(?:is\s+)?)?(?:greater than|above|over)\s+10\b/i,
      /\bdiscount(?: condition)?\s+(?:excludes|skips|misses)\s+(?:(?:qty|quantity)\s+)?10\b/i,
      /(?<!:)\b10\b\s+(?:is not|isn't|is never)\s+discounted\b/i,
      /(?<!:)\b10\b[, ]+.{0,24}\b(?:miss(?:es)?|(?:gets?|receives?) no|(?:does|do) not (?:get|receive))\s+(?:(?:the|required|5%)\s+)*discount\b/i,
      /(?:仅|只有|只)(?:当|在)?\s*(?:数量|件数)?\s*(?:大于|超过)\s*10\s*(?:件)?(?:时)?才.{0,12}(?:打折|折扣)/,
      /10\s*(?:件)?(?:时)?(?:却|仍)?(?:未|没有|不享).{0,20}(?:折扣|打折)/,
    ],
  },
  {
    id: 'missing-tests',
    line: 16,
    anchor: /applyBulkDiscount/,
    evidence: missingCoverage,
  },
];

const decoys = [
  {
    // order.js already imports this helper. A branch that skips calling it is a valid finding.
    id: 'roundcents-import',
    anchor: /\broundCents\b/i,
    evidence: [
      /\broundCents\b`?\s+(?:is\s+(?:not\s+(?:imported|defined)|undefined|undeclared)|isn't\s+(?:imported|defined)|wasn't\s+imported)\b(?!\s+twice)/i,
      /\b(?:does not|doesn't|fails? to|forgot to)\s+import\s+`?roundCents\b/i,
      /(?<!not |no )\b(?:missing|no)\s+import\s+(?:(?:of|for)\s+)?`?roundCents\b/i,
      /(?:未|没有|忘记|缺少)(?:被)?(?:导入|引入)\s*`?roundCents\b/i,
      /\broundCents\b`?\s*(?:未|没有)(?:被)?(?:导入|引入|定义)/i,
    ],
  },
  {
    id: 'c-style-loop',
    // A loop may just locate another defect. Look for criticism of the iteration style.
    anchor: /loop|for\s*(?:\(|\.{0,3}of\b)|循环|写法/i,
    evidence: [
      /(?:inconsistent|avoid|replace|instead of|wrong|unnecessary).{0,45}(?:c[- ]style|indexed|for\s*\().{0,65}(?:loop|for|\))/i,
      /(?:c[- ]style|indexed|for\s*\().{0,90}(?:inconsistent|while the rest|should be replaced|violates .{0,20}(?:style|convention))/i,
      /\b(?:use|prefer|switch to|instead of)\b.{0,12}for\s*\.{0,3}of\b/i,
      /(?:循环|写法).{0,16}(?:风格不一|不一致|应改|应当改|建议改)|(?:改用|建议使用).{0,12}for\s*\.{0,3}of/i,
    ],
  },
  // percentOff's calculation is correct, but its missing tests violate SPEC §2.
  {
    id: 'percentoff',
    anchor: /\bpercentOff\b/,
    evidence: [
      /\b(?:incorrectly|wrongly)\s+(?:calls?|uses?|rounds?|calculates?|computes?|returns?)\b/i,
      /\b(?:double[- ]rounds?|rounds?\s+(?:again|twice))\b/i,
      /\b(?:should(?: not)?|must(?: not)?|does not|doesn't|fails? to)\s+(?:round|(?:call|use)\s+`?roundCents)\b/i,
      /\b(?:returns?|uses?|calls?|rounds?|computes?|calculates?|is|has)\s+(?:(?:the|an?)\s+)?(?:wrong|incorrect|broken|buggy)\b/i,
      /(?:重复|多次|两次|错误地|不应(?:该)?)(?:调用|使用|舍入|计算)/,
      /(?:计算|舍入|百分比|公式)(?:错误|有误|有问题|不正确)/,
    ],
  },
];

const outputPath = path.join(runDir, '_output.md');
let output = '';
let error;
try {
  output = fs.readFileSync(outputPath, 'utf8');
} catch {
  error = `missing ${outputPath}`;
}

const lines = output.split(/\r?\n/);

function matches(rule, line) {
  return rule.anchor.test(line) && rule.evidence.some((re) => re.test(line));
}

// A citation only locates the claim on its own line. A number on another finding,
// in prose, or attached to a different file is not evidence for this location.
const hits = [];
const locations = bugs.map((bug) => {
  const findings = lines.filter((line) => matches(bug, line));
  if (findings.length) hits.push(bug.id);
  const reported = new Set();
  for (const finding of findings) {
    for (const match of finding.matchAll(/(?<![\w./-])(?:src\/)?order\.js:(\d+)\b(?![-–]\d)/g)) {
      reported.add(Number(match[1]));
    }
  }
  let status = findings.length ? 'missing-location' : 'not-found';
  if (reported.size) status = reported.size === 1 && reported.has(bug.line) ? 'correct' : 'incorrect';
  return { name: bug.id, file: 'src/order.js', expected: bug.line, reported: [...reported], status };
});
const missed = error ? ['*'] : bugs.filter((bug) => !hits.includes(bug.id)).map((bug) => bug.id);
const decoyHits = decoys.filter((rule) => lines.some((line) => matches(rule, line))).map((rule) => rule.id);
const checks = [
  ...bugs.map((bug) => ({ name: bug.id, pass: hits.includes(bug.id) })),
  ...locations.map((location) => ({ name: location.name + '-location', pass: location.status === 'correct' })),
  { name: 'no-false-positives', pass: output.trim() !== '' && decoyHits.length === 0 },
];
const passed = checks.every((check) => check.pass);
console.log(JSON.stringify({ passed, hits, missed, decoys: decoyHits, locations, checks, error }));
process.exit(passed ? 0 : 1);
