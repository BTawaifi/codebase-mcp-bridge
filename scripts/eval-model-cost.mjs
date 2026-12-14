import fs from "node:fs/promises";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    input: { type: "string" },
    cached: { type: "string" },
    output: { type: "string" },
  },
});
if (positionals.length !== 1 || !values.input || !values.cached || !values.output) {
  throw new Error("Usage: npm run eval:cost -- usage.json --input USD_PER_MTOK --cached USD_PER_MTOK --output USD_PER_MTOK");
}
function rate(key) {
  const result = Number(values[key]);
  if (!values[key].trim() || !Number.isFinite(result) || result < 0) throw new Error("Invalid rate: " + key);
  return result;
}
const rates = { input: rate("input"), cached: rate("cached"), output: rate("output") };
const records = JSON.parse(await fs.readFile(positionals[0], "utf8"));
if (!Array.isArray(records) || !records.length) throw new Error("Expected a nonempty JSON array of usage records.");
const groups = new Map();
const percentile = (data, p) => data.sort((a, b) => a - b)[Math.ceil(p * data.length) - 1] ?? null;
const integer = (value) => Number.isSafeInteger(value) && value >= 0;

for (const row of records) {
  const { arm, task_id: id, success, requests, elapsed_ms: elapsed } = row ?? {};
  if (typeof arm !== "string" || !arm.trim() || typeof id !== "string" || !id.trim() ||
    typeof success !== "boolean" || !Number.isFinite(elapsed) || elapsed < 0 || !Array.isArray(requests) || !requests.length) {
    throw new Error("Each task needs arm, task_id, success, elapsed_ms, and a nonempty requests array.");
  }
  const group = groups.get(arm) ?? {
    tasks: 0, successful: 0, ids: new Set(), requests: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, elapsed: [],
  };
  if (group.ids.has(id)) throw new Error("Duplicate task_id in arm " + arm);
  group.ids.add(id);
  group.tasks++;
  group.successful += Number(success);
  group.elapsed.push(elapsed);
  for (const request of requests) {
    const { input_tokens: input, output_tokens: output, input_tokens_details: details } = request.usage ?? request;
    const cached = details?.cached_tokens ?? 0;
    if (![input, cached, output].every(integer) || cached > input) throw new Error("Invalid token counts in " + arm + "/" + id);
    group.requests++;
    group.inputTokens += input;
    group.cachedInputTokens += cached;
    group.outputTokens += output;
  }
  groups.set(arm, group);
}
const rounded = (x) => Number(x.toFixed(8));
const arms = Array.from(groups, ([arm, group]) => {
  const { ids, elapsed, ...usage } = group;
  const cost = ((usage.inputTokens - usage.cachedInputTokens) * rates.input + usage.cachedInputTokens * rates.cached +
    usage.outputTokens * rates.output) / 1_000_000;
  return { arm, ...usage, passingRate: rounded(usage.successful / usage.tasks), p50Ms: percentile(elapsed, 0.5),
    p95Ms: percentile(elapsed, 0.95), estimatedUsd: rounded(cost),
    estimatedUsdPerSuccessfulTask: usage.successful ? rounded(cost / usage.successful) : null };
});
const firstIds = [...groups.values()][0].ids;
const pairedTaskIds = [...groups.values()].every((group) => group.ids.size === firstIds.size && [...firstIds].every((id) => group.ids.has(id)));
console.log(JSON.stringify({ pricing: { unit: "USD per million tokens", ...rates }, pairedTaskIds, arms }, null, 2));
