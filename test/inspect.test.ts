import { describe, expect, it } from "vitest";
import { parseCheckArgs, runCheckCommand } from "../src/viewer/check-command.js";
import {
  action,
  agent,
  choice,
  compute,
  defineHumanChoices,
  defineWorkflow,
  humanDecision,
  idempotentEffect,
  inspectWorkflow,
  manualEffect,
  renderInspectionMermaid,
  shell,
} from "../src/workflows/index.js";

function sampleWorkflow() {
  const choices = defineHumanChoices({
    approve: choice({ label: "Approve" }),
    reject: choice({ label: "Reject" }),
  });

  return defineWorkflow({
    name: "sample-check",
    title: "Sample workflow for inspection",
    startAt: "plan",
    nodes: {
      plan: agent({
        agent: "claude",
        model: "sonnet",
        allowedTools: ["Read", "Bash"],
        prompt: () => "Draft a plan",
      }),
      gate: humanDecision({
        audience: "operator",
        choices,
        request: () => ({
          title: "Approve?",
          subject: { ok: true },
          presentation: {
            schema: "pi-workflows.decision-presentation.v1",
            summary: "Approve?",
            blocks: [],
          },
        }),
      }),
      deploy: shell({
        effect: manualEffect("deploy.prod"),
        exec: () => ({ command: "echo", args: ["deploy"] }),
      }),
      check: action({
        effect: idempotentEffect("verify.check"),
        run: () => ({ ok: true }),
      }),
      assess: compute({
        run: ({ outputs }) => {
          if (!outputs.check) throw new Error("Missing check output");
          return { route: "done" };
        },
      }),
      recover: compute({
        run: () => ({ recovered: true }),
      }),
      done: compute({
        run: () => ({ finished: true }),
      }),
    },
    edges: [
      { from: "plan", to: "gate" },
      {
        from: "gate",
        switch: {
          on: "$.response.choice",
          // Deliberately omit `reject` to verify missing-choice detection.
          cases: { approve: "deploy" },
        },
      },
      { from: "deploy", to: "check" },
      {
        from: "check",
        switch: {
          on: "$result.outcome",
          cases: { ok: "assess", failed: "recover" },
        },
      },
      {
        from: "assess",
        switch: {
          on: "$.route",
          cases: { done: "done", retry: "deploy" },
        },
      },
      { from: "recover", to: "done" },
    ],
  });
}

describe("inspectWorkflow", () => {
  it("inventories gates, effects, agents, throws, and flags missing safety edges", () => {
    const result = inspectWorkflow(sampleWorkflow());

    expect(result.name).toBe("sample-check");
    expect(result.nodeCount).toBe(7);
    expect(result.edgeCount).toBe(6);

    // Gate inspection
    expect(result.gates).toHaveLength(1);
    expect(result.gates[0]?.nodeId).toBe("gate");
    expect(result.gates[0]?.missingChoiceEdges).toEqual(["reject"]);
    expect(result.findings.some((f) => f.code === "gate-missing-choice-edge")).toBe(true);
    expect(result.findings.some((f) => f.code === "gate-no-timeout")).toBe(true);

    // Effects & manualEffect hardstop
    expect(result.effects).toHaveLength(2);
    expect(
      result.findings.some((f) => f.code === "manual-effect-hardstop" && f.nodeId === "deploy"),
    ).toBe(true);

    // Safety edges: `check` handles `failed` so it should NOT be flagged unhandled-failure,
    // while `deploy` and `plan` do NOT handle `failed`.
    expect(
      result.findings.some((f) => f.code === "unhandled-failure" && f.nodeId === "check"),
    ).toBe(false);
    expect(
      result.findings.some((f) => f.code === "unhandled-timeout" && f.nodeId === "check"),
    ).toBe(true);
    expect(
      result.findings.some((f) => f.code === "unhandled-failure" && f.nodeId === "deploy"),
    ).toBe(true);
    expect(result.findings.some((f) => f.code === "unhandled-failure" && f.nodeId === "plan")).toBe(
      true,
    );

    // Agent validation & broad tool checks
    expect(result.findings.some((f) => f.code === "agent-no-validate" && f.nodeId === "plan")).toBe(
      true,
    );
    expect(result.findings.some((f) => f.code === "agent-broad-tools" && f.nodeId === "plan")).toBe(
      true,
    );

    // Explicit throw detection in compute node
    expect(result.throws).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          nodeId: "assess",
          callback: "run",
        }),
      ]),
    );
    expect(result.findings.some((f) => f.code === "explicit-throw" && f.nodeId === "assess")).toBe(
      true,
    );
  });

  it("enumerates completion paths, hardstop paths, chokepoints, cycles, and mermaid statechart", () => {
    const result = inspectWorkflow(sampleWorkflow());

    expect(result.paths.terminalNodes).toEqual(["done"]);
    expect(result.paths.completionPaths.length).toBeGreaterThanOrEqual(2);
    expect(result.paths.hardstopPaths.length).toBeGreaterThanOrEqual(2);
    expect(result.paths.chokepoints).toContain("plan");
    expect(result.paths.chokepoints).toContain("done");
    expect(result.paths.cycles.length).toBe(1);
    expect(result.paths.cycles[0]?.hasExit).toBe(true);

    const mermaid = renderInspectionMermaid(result);
    expect(mermaid).toContain("stateDiagram-v2");
    expect(mermaid).toContain("HARDSTOP");
    expect(mermaid).toContain("$result.outcome=failed");
  });

  it("enforces --max-gates and --no-manual-effects policies", () => {
    const result = inspectWorkflow(sampleWorkflow(), {
      maxGates: 0,
      noManualEffects: true,
    });

    expect(
      result.findings.some((f) => f.code === "policy-max-gates" && f.severity === "error"),
    ).toBe(true);
    expect(
      result.findings.some((f) => f.code === "policy-no-manual-effects" && f.severity === "error"),
    ).toBe(true);
  });
});

describe("check CLI command", () => {
  it("parses flags and rejects invalid arguments", () => {
    const parsed = parseCheckArgs([
      "my.workflow.ts",
      "--json",
      "--paths",
      "--strict",
      "--max-gates",
      "1",
      "--no-manual-effects",
    ]);
    expect(parsed.workflowRef).toBe("my.workflow.ts");
    expect(parsed.json).toBe(true);
    expect(parsed.paths).toBe(true);
    expect(parsed.strict).toBe(true);
    expect(parsed.maxGates).toBe(1);
    expect(parsed.noManualEffects).toBe(true);

    expect(parseCheckArgs([]).workflowRef).toBeUndefined();
    expect(parseCheckArgs(["--all"]).all).toBe(true);
    expect(() => parseCheckArgs(["a.ts", "--max-gates", "abc"])).toThrow(/non-negative integer/);
  });

  it("returns exit code 0 on clean workflow and 1 on policy/error failure", async () => {
    const clean = defineWorkflow({
      name: "clean-flow",
      startAt: "a",
      nodes: {
        a: compute({ run: () => ({ ok: true }) }),
        b: compute({ run: () => ({ done: true }) }),
      },
      edges: [{ from: "a", to: "b" }],
    });

    let stdout = "";
    let stderr = "";
    const io = {
      stdout: (t: string) => {
        stdout += t;
      },
      stderr: (t: string) => {
        stderr += t;
      },
    };

    const codeOk = await runCheckCommand(["clean", "--paths"], io, {
      resolve: async () => ({
        definition: clean,
        source: { kind: "file", path: "/tmp/clean.workflow.ts", hash: "abc" },
        sources: [],
        sourceKind: "path",
      }),
    });
    expect(codeOk).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toContain("Workflow: clean-flow");
    expect(stdout).toContain("Completion Paths (1):");

    stdout = "";
    const codeFail = await runCheckCommand(["sample", "--max-gates", "0", "--json"], io, {
      resolve: async () => ({
        definition: sampleWorkflow(),
        source: { kind: "file", path: "/tmp/sample.workflow.ts", hash: "def" },
        sources: [],
        sourceKind: "path",
      }),
    });
    expect(codeFail).toBe(1);
    const parsedJson = JSON.parse(stdout);
    expect(parsedJson.name).toBe("sample-check");
    expect(parsedJson.findings.some((f: { code: string }) => f.code === "policy-max-gates")).toBe(
      true,
    );

    // No-arg interactive picker picks item #1
    stdout = "";
    stderr = "";
    const codePick = await runCheckCommand([], io, {
      isTty: true,
      discover: async () => [
        { name: "clean-flow", ref: "/tmp/clean.workflow.ts", source: "project" },
      ],
      prompt: async () => "1",
      resolve: async () => ({
        definition: clean,
        source: { kind: "file", path: "/tmp/clean.workflow.ts", hash: "abc" },
        sources: [],
        sourceKind: "path",
      }),
    });
    expect(codePick).toBe(0);
    expect(stdout).toContain("Workflow: clean-flow");
  });
});
