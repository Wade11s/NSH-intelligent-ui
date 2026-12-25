/**
 * Deterministic ~4 KB answer used by the IU-012 steady-state commit benchmark.
 * Kept in its own module so the harness and the test agree on length/chunks.
 */

function buildBenchAnswer(): string {
  const parts: string[] = [];
  parts.push("# Bagel recipe scaling benchmark\n\n");
  parts.push('<TrackedBlock id="bench-closed" label="Bench" />\n\n');
  parts.push(
    '<Slider id="bench-slider" bind="bagels" min={3} max={12} initial={3} label="Bagels" />\n\n',
  );
  parts.push(
    "| Step | Time | Notes |\n" +
      "| --- | --- | --- |\n" +
      "| Mix | 10m | Flour, water, yeast, salt |\n" +
      "| Rest | 30m | Cover and wait |\n" +
      "| Shape | 15m | Divide and roll |\n" +
      "| Boil | 2m | Both sides |\n" +
      "| Bake | 20m | Until golden |\n\n",
  );
  for (let index = 1; index <= 16; index += 1) {
    parts.push(
      `## Section ${index}\n\n` +
        `This paragraph exercises steady-state streaming commits with ordinary ` +
        `Markdown prose, inline \`code\`, and a value that changes while the ` +
        `answer is still arriving: {${index} * 2}.\n\n` +
        `- ingredient note ${index}\n` +
        `- timing note ${index}\n\n`,
    );
  }
  parts.push(
    "```chart\n" +
      '{"type":"bar","title":"Bake curve","data":[1,2,3,4,5]}\n' +
      "```\n\n",
  );
  parts.push("End of benchmark.");
  return parts.join("");
}

export const BENCH_ANSWER = buildBenchAnswer();
export const BENCH_CHUNK_COUNT = 64;
export const BENCH_DELAY_MS = 10;
