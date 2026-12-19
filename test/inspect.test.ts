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
  runWorkflowProbe,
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
  it("inventories gates, enforcement, effects, throws, and keeps hardstops as INFO", () => {
    const result = inspectWorkflow(sampleWorkflow());

    expect(result.name).toBe("sample-check");
    expect(result.verdict).toBe("UNFIT TO RUN");
    expect(result.nodeCount).toBe(7);
    expect(result.edgeCount).toBe(6);

    // Gate missing-choice is a blocking error
    expect(result.gates).toHaveLength(1);
    expect(result.gates[0]?.missingChoiceEdges).toEqual(["reject"]);
    expect(
      result.findings.some((f) => f.code === "gate-missing-choice-edge" && f.severity === "error"),
    ).toBe(true);

    // Hardstops and manualEffects are INFO (factual visibility, not blocking warnings)
    const manualFinding = result.findings.find(
      (f) => f.code === "manual-effect-hardstop" && f.nodeId === "deploy",
    );
    expect(manualFinding?.severity).toBe("info");
    const unhandledDeploy = result.findings.find(
      (f) => f.code === "unhandled-failure" && f.nodeId === "deploy",
    );
    expect(unhandledDeploy?.severity).toBe("info");
    expect(
      result.findings.some((f) => f.code === "unhandled-failure" && f.nodeId === "check"),
    ).toBe(false);

    // Enforcement & retries inventory
    expect(result.enforcement.retryLoops).toHaveLength(1);
    expect(result.enforcement.manualHardstops).toEqual(["deploy"]);
    expect(result.enforcement.judges.some((j) => j.nodeId === "gate" && j.kind === "gate")).toBe(
      true,
    );
    expect(result.enforcement.judges.some((j) => j.nodeId === "assess" && j.kind === "throw")).toBe(
      true,
    );

    // Explicit throw detection
    expect(result.throws).toEqual(
      expect.arrayContaining([expect.objectContaining({ nodeId: "assess", callback: "run" })]),
    );
  });

  it("detects unwelcomed switch routes, bare return undefined, and run-3 undefined JSON properties", () => {
    const buggy = defineWorkflow({
      name: "abort-traps",
      startAt: "start",
      nodes: {
        start: compute({
          run: ({ input }) => {
            if (!input) return;
            return { route: "abort" };
          },
        }),
        optionalStep: action({
          effect: idempotentEffect("opt.step"),
          run: () => ({ value: 1 }),
        }),
        finish: compute({
          run: ({ outputs, results }) => {
            const url = "";
            return {
              url: url ? url + "/ok" : undefined,
              visualReview: outputs.optionalStep,
              repairError: results.optionalStep?.error,
            };
          },
        }),
      },
      edges: [
        {
          from: "start",
          switch: {
            on: "$.route",
            cases: { go: "optionalStep", skip: "finish" },
          },
        },
        { from: "optionalStep", to: "finish" },
      ],
    });

    const result = inspectWorkflow(buggy);
    expect(result.verdict).toBe("UNFIT TO RUN");
    expect(
      result.findings.some((f) => f.code === "bare-return-undefined" && f.nodeId === "start"),
    ).toBe(true);
    expect(
      result.findings.some((f) => f.code === "unwelcomed-switch-route" && f.nodeId === "start"),
    ).toBe(true);
    const jsonFindings = result.findings.filter(
      (f) => f.code === "json-roundtrip-undefined" && f.nodeId === "finish",
    );
    expect(jsonFindings.length).toBeGreaterThanOrEqual(3);
    expect(result.registry.find((r) => r.id === "F-041")?.status).toBe("CHECKED (FAIL)");
  });

  it("accepts JSON.parse(JSON.stringify(...)) sanitization and boolean optional-chaining comparisons", () => {
    const sanitized = defineWorkflow({
      name: "sanitized-flow",
      startAt: "a",
      nodes: {
        a: compute({
          run: ({ results }) => {
            const buildPassed = results.a?.outcome !== "failed";
            const result = { url: undefined, ok: true, buildPassed };
            return JSON.parse(JSON.stringify(result));
          },
        }),
        b: compute({
          run: ({ results }) => ({
            buildPassed: results.a?.outcome !== "failed",
            fallback: results.a?.error ?? null,
          }),
        }),
      },
      edges: [{ from: "a", to: "b" }],
    });

    const result = inspectWorkflow(sanitized);
    expect(result.verdict).toBe("INCOMPLETE");
    expect(result.verdictDetail).toContain("4 of 5 known-failure checks NOT RUN");
    expect(result.findings.some((f) => f.code === "json-roundtrip-undefined")).toBe(false);
  });

  it("enumerates completion paths, hardstop paths, chokepoints, cycles, and mermaid statechart", () => {
    const result = inspectWorkflow(sampleWorkflow());

    expect(result.paths.terminalNodes).toEqual(["done"]);
    expect(result.paths.completionPaths.length).toBeGreaterThanOrEqual(2);
    expect(result.paths.hardstopPaths.length).toBeGreaterThanOrEqual(2);
    expect(result.paths.chokepoints).toContain("plan");
    expect(result.paths.chokepoints).toContain("done");
    expect(result.paths.cycles.length).toBe(1);

    const mermaid = renderInspectionMermaid(result);
    expect(mermaid).toContain("stateDiagram-v2");
    expect(mermaid).toContain("HARDSTOP");
    expect(mermaid).toContain("$result.outcome=failed");
  });

  it("blocks retry loops by default and enforces --max-gates, --max-loops, and --no-manual-effects", () => {
    const defaultResult = inspectWorkflow(sampleWorkflow());
    expect(defaultResult.verdict).toBe("UNFIT TO RUN");
    expect(
      defaultResult.findings.some((f) => f.code === "policy-max-loops" && f.severity === "error"),
    ).toBe(true);

    const allowedLoop = inspectWorkflow(sampleWorkflow(), { maxLoops: 1 });
    expect(allowedLoop.findings.some((f) => f.code === "policy-max-loops")).toBe(false);

    const result = inspectWorkflow(sampleWorkflow(), {
      maxGates: 0,
      maxLoops: 0,
      noManualEffects: true,
    });

    expect(
      result.findings.some((f) => f.code === "policy-max-gates" && f.severity === "error"),
    ).toBe(true);
    expect(
      result.findings.some((f) => f.code === "policy-max-loops" && f.severity === "error"),
    ).toBe(true);
    expect(
      result.findings.some((f) => f.code === "policy-no-manual-effects" && f.severity === "error"),
    ).toBe(true);
  });
});

describe("runWorkflowProbe", () => {
  it("catches invalid input (F-028), strict JSON undefined output (F-041), and check failures (F-035)", async () => {
    const wf = defineWorkflow({
      name: "probe-target",
      startAt: "prepare",
      input: (raw) => {
        if (
          !raw ||
          typeof raw !== "object" ||
          typeof (raw as { repo?: unknown }).repo !== "string"
        ) {
          throw new Error("repo string required");
        }
        return raw;
      },
      nodes: {
        prepare: compute({ run: ({ input }) => ({ repo: (input as { repo: string }).repo }) }),
        badJson: compute({ run: () => ({ ok: true, missing: undefined }) }),
        failingCheck: action({
          effect: idempotentEffect("probe.check"),
          run: () => ({ failures: ["74 tests failed on base"] }),
        }),
        passingCheck: action({
          effect: idempotentEffect("probe.pass"),
          run: () => ({ failures: [], route: "done" }),
        }),
        done: compute({ run: () => ({ ok: true }) }),
      },
      edges: [
        { from: "prepare", to: "passingCheck" },
        { from: "passingCheck", switch: { on: "$.route", cases: { done: "done" } } },
        { from: "badJson", to: "done" },
        { from: "failingCheck", to: "done" },
      ],
    });

    // Build a reachable version of wf for each probe scenario
    const validWf = defineWorkflow({
      name: "probe-valid",
      startAt: "prepare",
      input: wf.input!,
      nodes: {
        prepare: wf.nodes.prepare!,
        passingCheck: wf.nodes.passingCheck!,
        browser: action({
          effect: idempotentEffect("probe.browser"),
          run: () => ({ ok: true }),
        }),
        done: wf.nodes.done!,
      },
      edges: [
        { from: "prepare", to: "passingCheck" },
        { from: "passingCheck", switch: { on: "$.route", cases: { done: "browser" } } },
        { from: "browser", to: "done" },
      ],
    });

    // Bad input fails F-028
    const badInputProbe = await runWorkflowProbe(validWf, { nodeIds: ["prepare"], input: {} });
    expect(badInputProbe.inputValid).toBe(false);
    const inspBadInput = inspectWorkflow(validWf, { probe: badInputProbe });
    expect(inspBadInput.verdict).toBe("UNFIT TO RUN");
    expect(inspBadInput.registry.find((r) => r.id === "F-028")?.status).toBe("CHECKED (FAIL)");

    // Partial probe (without browser) stays INCOMPLETE because F-038/F-040 was not run
    const partialProbe = await runWorkflowProbe(validWf, {
      nodeIds: ["prepare", "passingCheck"],
      input: { repo: "/tmp" },
    });
    expect(partialProbe.inputValid).toBe(true);
    const inspPartial = inspectWorkflow(validWf, { probe: partialProbe });
    expect(inspPartial.verdict).toBe("INCOMPLETE");
    expect(inspPartial.registry.find((r) => r.id === "F-035")?.status).toBe("CHECKED (PASS)");

    // Full probe (prepare + check + browser) passes all 5 checks -> NO BLOCKERS DETECTED
    const fullProbe = await runWorkflowProbe(validWf, {
      nodeIds: ["prepare", "passingCheck", "browser"],
      input: { repo: "/tmp" },
    });
    expect(fullProbe.steps.every((s) => s.outcome === "ok")).toBe(true);
    const inspFull = inspectWorkflow(validWf, { probe: fullProbe });
    expect(inspFull.verdict).toBe("NO BLOCKERS DETECTED");
    expect(inspFull.registry.every((r) => r.status === "CHECKED (PASS)")).toBe(true);

    // Live undefined property fails strict JSON round-trip (F-041)
    const badJsonWf = defineWorkflow({
      name: "probe-bad-json",
      startAt: "badJson",
      nodes: { badJson: wf.nodes.badJson! },
      edges: [],
    });
    const badJsonProbe = await runWorkflowProbe(badJsonWf, { nodeIds: ["badJson"] });
    expect(badJsonProbe.steps[0]?.jsonRoundTrip).toBe("failed");

    // Live check returning failures[] fails F-035
    const redBaseWf = defineWorkflow({
      name: "probe-red-base",
      startAt: "failingCheck",
      nodes: { failingCheck: wf.nodes.failingCheck! },
      edges: [],
    });
    const redBaseProbe = await runWorkflowProbe(redBaseWf, { nodeIds: ["failingCheck"] });
    expect(redBaseProbe.steps[0]?.outcome).toBe("failed");
    const inspRed = inspectWorkflow(redBaseWf, { probe: redBaseProbe });
    expect(inspRed.verdict).toBe("UNFIT TO RUN");
    expect(inspRed.findings.some((f) => f.code === "probe-check-failures")).toBe(true);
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
      "--max-loops",
      "0",
      "--no-manual-effects",
      "--run",
      "prepare,check",
      "--input",
      '{"repo":"/tmp"}',
    ]);
    expect(parsed.workflowRef).toBe("my.workflow.ts");
    expect(parsed.json).toBe(true);
    expect(parsed.paths).toBe(true);
    expect(parsed.strict).toBe(true);
    expect(parsed.maxGates).toBe(1);
    expect(parsed.maxLoops).toBe(0);
    expect(parsed.noManualEffects).toBe(true);
    expect(parsed.runNodes).toEqual(["prepare", "check"]);
    expect(parsed.input).toEqual({ repo: "/tmp" });

    expect(parseCheckArgs([]).workflowRef).toBeUndefined();
    expect(parseCheckArgs(["--all"]).all).toBe(true);
    expect(() => parseCheckArgs(["a.ts", "--max-gates", "abc"])).toThrow(/non-negative integer/);
    expect(() => parseCheckArgs(["a.ts", "--max-loops", "abc"])).toThrow(/non-negative integer/);
    expect(() => parseCheckArgs(["a.ts", "--input", "{bad"])).toThrow(/Invalid JSON/);
  });

  it("returns exit code 0 on clean workflow and 1 on blocker/policy failure", async () => {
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
    expect(stdout).toContain("Verdict:  INCOMPLETE — 4 of 5 known-failure checks NOT RUN");
    expect(stdout).toContain("Enforcement & Retries:");
    expect(stdout).toContain("Known-Failure Checks:");

    stdout = "";
    const codeFail = await runCheckCommand(["sample", "--max-loops", "0", "--json"], io, {
      resolve: async () => ({
        definition: sampleWorkflow(),
        source: { kind: "file", path: "/tmp/sample.workflow.ts", hash: "def" },
        sources: [],
        sourceKind: "path",
      }),
    });
    expect(codeFail).toBe(1);
    const parsedJson = JSON.parse(stdout);
    expect(parsedJson.verdict).toBe("UNFIT TO RUN");
    expect(parsedJson.findings.some((f: { code: string }) => f.code === "policy-max-loops")).toBe(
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
