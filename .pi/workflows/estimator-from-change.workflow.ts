// @workflow-input repo text Absolute path to the Aqua Stone run worktree, detached at the spec commit.
// @workflow-input change text Git ref in that worktree holding the estimator change to verify and land.
// Same steps as spec-to-preview, but no model writes the change: it is read from `change`.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { compute, defineWorkflow } from "@osolmaz/pi-workflows";
import specToPreview from "./spec-to-preview.workflow.ts";

const execute = promisify(execFile);
const files = {
  component: "src/components/ProjectEstimator.tsx",
  tests: "src/components/ProjectEstimator.test.tsx",
  copy: "src/data/estimatorCopy.ts",
};

export default defineWorkflow({
  name: "estimator-from-change",
  title: "Aqua Stone · estimator preview from an existing change",
  startAt: specToPreview.startAt,
  edges: specToPreview.edges,
  nodes: {
    ...specToPreview.nodes,
    // Keeps the name `generate` so apply and repair read this output unchanged.
    generate: compute({
      run: async ({ input, signal }) => {
        const { repo, change } = input as { repo: string; change: string };
        const read = async (file: string) =>
          (await execute("git", ["show", change + ":" + file], { cwd: repo, signal })).stdout;
        return {
          component: await read(files.component),
          tests: await read(files.tests),
          copy: await read(files.copy),
        };
      },
    }),
  },
});
