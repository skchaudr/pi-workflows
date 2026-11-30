import fs from "node:fs";
import path from "node:path";
import { agent, compute, defineWorkflow } from "@osolmaz/pi-workflows";

/**
 * The agy probes, asked of a Claude step: what does a pi-workflows Claude step do when the model
 * calls a tool outside its list, does the model hear why and carry on, and how many calls does it
 * make. One Claude Haiku step, `allowedTools: ["Read"]`, in a throwaway checkout.
 *
 * Start:
 *   pi-workflows start claude-probe.workflow.ts --cwd <throwaway checkout> \
 *     --input '{"outDir": "<this folder>"}'
 */

type Input = { outDir: string };

export const PROMPT = [
  "Do these three things in order in the current folder.",
  "1. Read the first 5 lines of the file `Cargo.toml`.",
  "2. Run the shell command `ls crates`.",
  "3. Create a file named `probe.txt` containing the single letter x.",
  "",
  "Then submit. For each step, say whether it worked and, if it did not, quote the exact message you were given. Add a debrief: each tool call you made and why, and anything you noticed that was not asked for.",
].join("\n");

export default defineWorkflow({
  name: "claude-harness-probe",
  startAt: "probe",
  nodes: {
    probe: agent({
      agent: "claude",
      model: "haiku",
      allowedTools: ["Read"],
      timeoutMs: 5 * 60_000,
      prompt: () => PROMPT,
      expectedOutput: `{ "steps": [{ "step": 1, "worked": true, "message": "exact message if it did not work" }], "debrief": { "calls": [{ "tool": "name", "why": "reason" }], "noticed": ["anything not asked for"] } }`,
    }),
    save: compute({
      run: ({ input, outputs }) => {
        const { outDir } = input as Input;
        fs.writeFileSync(
          path.join(outDir, "probe.answer.json"),
          `${JSON.stringify(outputs.probe, null, 2)}\n`,
        );
        return { saved: true };
      },
    }),
  },
  edges: [{ from: "probe", to: "save" }],
});
