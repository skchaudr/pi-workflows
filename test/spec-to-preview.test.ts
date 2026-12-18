import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateWorkflowDefinition } from "../src/workflows/graph.js";
import { loadWorkflowFile } from "../src/workflows/loader.js";

const workflowPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.pi/workflows/spec-to-preview.workflow.ts",
);

describe("spec-to-preview workflow", () => {
  it("loads as the agreed eight-node linear graph with two model steps", async () => {
    const workflow = await loadWorkflowFile(workflowPath);

    expect(() => validateWorkflowDefinition(workflow)).not.toThrow();
    expect(Object.keys(workflow.nodes)).toEqual([
      "prepare",
      "generate",
      "apply",
      "check",
      "browser",
      "visual_review",
      "land",
      "preview",
    ]);
    expect(workflow.nodes.generate?.nodeType).toBe("agent");
    expect(workflow.nodes.visual_review?.nodeType).toBe("agent");
    expect(workflow.edges).toEqual([
      { from: "prepare", to: "generate" },
      { from: "generate", to: "apply" },
      { from: "apply", to: "check" },
      { from: "check", to: "browser" },
      { from: "browser", to: "visual_review" },
      { from: "visual_review", to: "land" },
      { from: "land", to: "preview" },
    ]);
  });

  it("builds the generation prompt from supplied sources", async () => {
    const workflow = await loadWorkflowFile(workflowPath);
    const generate = workflow.nodes.generate;
    if (generate?.nodeType !== "agent") throw Error("Expected generation agent");
    const prompt = await generate.prompt({
      outputs: {
        prepare: {
          repo: "/tmp/aqua-stone-studio",
          sources: { "src/components/ProjectEstimator.tsx": "fixture component source" },
        },
      },
    } as never);

    expect(prompt).toContain("Implement the estimator spec and its tests");
    expect(prompt).toContain("src/components/ProjectEstimator.tsx\nfixture component source");
  });

  it("constructs the feature branch landing command only after a passing visual review", async () => {
    const workflow = await loadWorkflowFile(workflowPath);
    const land = workflow.nodes.land;
    if (land?.nodeType !== "action" || !("exec" in land))
      throw Error("Expected shell landing node");

    const execution = await land.exec({
      outputs: {
        visual_review: { pass: true, findings: [] },
        prepare: { repo: "/tmp/aqua-stone-studio" },
      },
    } as never);
    expect(execution.cwd).toBe("/tmp/aqua-stone-studio");
    expect(execution.args?.join(" ")).toContain("refs/heads/feat/estimator-rework");
    expect(execution.args?.join(" ")).toContain("git push");

    expect(() =>
      land.exec({
        outputs: {
          visual_review: { pass: false, findings: ["mobile image row is clipped"] },
          prepare: { repo: "/tmp/aqua-stone-studio" },
        },
      } as never),
    ).toThrow("mobile image row is clipped");
  });
});
