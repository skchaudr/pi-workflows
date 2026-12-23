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

function boundedRepairWorkflow() {
  return defineWorkflow({
    name: "bounded-repair",
    startAt: "prepare",
    maxSteps: 12,
    nodes: {
      prepare: compute({ run: () => ({ ok: true }) }),
      check: action({
        effect: idempotentEffect("demo.check"),
        run: () => ({ failures: [], route: "done" }),
      }),
      repair: agent({
        agent: "claude",
        model: "sonnet",
        allowedTools: ["Read", "Edit", "Bash"],
        prompt: ({ results }) => `Repair the failed check error: ${results.check?.error ?? ""}`,
      }),
      done: compute({ run: () => ({ finished: true }) }),
    },
    edges: [
      { from: "prepare", to: "check" },
      {
        from: "check",
        switch: {
          on: "$result.outcome",
          cases: { ok: "done", failed: "repair" },
        },
      },
      {
        from: "repair",
        switch: {
          on: "$result.outcome",
          cases: { ok: "check", failed: "repair" },
        },
      },
    ],
  });
}

describe("inspectWorkflow", () => {
  it("keeps unhandled failures and non-fixer failure routes as INFO, while blocking missing gate choices and unbounded loops", () => {
    const result = inspectWorkflow(sampleWorkflow());

    expect(result.name).toBe("sample-check");
    expect(result.verdict).toBe("UNFIT TO RUN");
    expect(result.nodeCount).toBe(7);
    expect(result.edgeCount).toBe(6);

    // Gate missing-choice is a blocker
    expect(result.gates).toHaveLength(1);
    expect(result.gates[0]?.missingChoiceEdges).toEqual(["reject"]);
    expect(
      result.findings.some((f) => f.code === "gate-missing-choice-edge" && f.severity === "error"),
    ).toBe(true);

    // Plain nodes without failed edges and non-fixer failure routes stay INFO (do not force failed edges)
    expect(
      result.findings.find((f) => f.code === "unhandled-failure" && f.nodeId === "deploy")
        ?.severity,
    ).toBe("info");
    expect(
      result.findings.find((f) => f.code === "failure-no-fixer-turn" && f.nodeId === "check")
        ?.severity,
    ).toBe("info");

    // Unbounded loop (no maxSteps) blocks
    expect(
      result.findings.some((f) => f.code === "cycle-unbounded" && f.severity === "error"),
    ).toBe(true);

    // manualEffect itself stays INFO unless --no-manual-effects
    expect(
      result.findings.find((f) => f.code === "manual-effect-hardstop" && f.nodeId === "deploy")
        ?.severity,
    ).toBe("info");

    // Enforcement & retries inventory keeps the loop listed
    expect(result.enforcement.retryLoops.length).toBeGreaterThanOrEqual(1);
    expect(result.enforcement.manualHardstops).toEqual(["deploy"]);
    expect(result.throws).toEqual(
      expect.arrayContaining([expect.objectContaining({ nodeId: "assess", callback: "run" })]),
    );
  });

  it("allows a bounded repair loop by default when fixer has edit tools and fix intent", () => {
    const result = inspectWorkflow(boundedRepairWorkflow());
    expect(result.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(result.enforcement.retryLoops.length).toBeGreaterThanOrEqual(1);
    expect(result.verdict).toBe("INCOMPLETE");
    expect(result.verdictDetail).toContain("1 of 2 applicable checks NOT RUN");
    expect(result.verdictDetail).toContain("run with --run prepare,check");
    expect(result.registry.find((r) => r.id === "F-038/F-040")?.status).toBe("NOT APPLICABLE");
    expect(result.registry.find((r) => r.id === "F-037")?.status).toBe("NOT APPLICABLE");
  });

  it("blocks fixer agents with no edit tools or no stated fix intent", () => {
    const weakFixer = defineWorkflow({
      name: "weak-fixer",
      startAt: "check",
      maxSteps: 10,
      nodes: {
        check: action({
          effect: idempotentEffect("weak.check"),
          run: () => ({ ok: true }),
        }),
        repair: agent({
          agent: "claude",
          model: "sonnet",
          allowedTools: ["Read"],
          prompt: () => "Look around the workspace.",
        }),
        done: compute({ run: () => ({ ok: true }) }),
      },
      edges: [
        {
          from: "check",
          switch: { on: "$result.outcome", cases: { ok: "done", failed: "repair" } },
        },
        {
          from: "repair",
          switch: { on: "$result.outcome", cases: { ok: "check", failed: "repair" } },
        },
      ],
    });

    const result = inspectWorkflow(weakFixer);
    expect(result.verdict).toBe("UNFIT TO RUN");
    expect(
      result.findings.some(
        (f) => f.code === "fixer-cannot-edit" && f.nodeId === "repair" && f.severity === "error",
      ),
    ).toBe(true);
    expect(
      result.findings.some(
        (f) => f.code === "fixer-no-intent" && f.nodeId === "repair" && f.severity === "error",
      ),
    ).toBe(true);
  });

  it("honors committed approval exceptions and ignores uncommitted ones", () => {
    const wf = defineWorkflow({
      name: "needs-approval",
      startAt: "check",
      nodes: {
        check: action({
          effect: idempotentEffect("demo.check"),
          run: () => ({ ok: true }),
        }),
        repair: agent({
          agent: "claude",
          model: "sonnet",
          allowedTools: ["Read"],
          prompt: ({ results }) => `Repair error: ${results.check?.error ?? ""}`,
        }),
        done: compute({ run: () => ({ ok: true }) }),
      },
      edges: [
        {
          from: "check",
          switch: { on: "$result.outcome", cases: { ok: "done", failed: "repair" } },
        },
        { from: "repair", to: "check" },
      ],
    });

    // Without approvals -> blocked on fixer-cannot-edit and cycle-unbounded
    expect(inspectWorkflow(wf).verdict).toBe("UNFIT TO RUN");

    // With committed approval -> downgraded to INFO (INCOMPLETE until --run)
    const approved = inspectWorkflow(wf, {
      approvals: {
        allowFindings: ["fixer-cannot-edit:repair", "cycle-unbounded"],
        reason: "Sab approved read-only patcher",
      },
    });
    expect(approved.verdict).toBe("INCOMPLETE");
    expect(approved.findings.some((f) => f.message.includes("[APPROVED"))).toBe(true);

    // With uncommitted warning -> still blocked
    const dirty = inspectWorkflow(wf, {
      approvals: {
        allowFindings: [],
        uncommittedWarning: "Ignoring uncommitted approval file",
      },
    });
    expect(dirty.verdict).toBe("UNFIT TO RUN");
    expect(dirty.findings.some((f) => f.code === "approval-file-uncommitted")).toBe(true);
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
    expect(result.verdict).toBe("NO BLOCKERS DETECTED");
    expect(result.verdictDetail).toContain("all 1 applicable check(s) passed (4 not applicable)");
    expect(result.suggestedProbeNodes).toEqual([]);
    expect(result.findings.some((f) => f.code === "json-roundtrip-undefined")).toBe(false);
  });

  it("marks inapplicable browser/worktree probes and skips --run suggestions when verify needs agent/checkpoint outputs", () => {
    const choices = defineHumanChoices({
      approve: choice({ label: "Approve" }),
      reject: choice({ label: "Reject" }),
    });

    const terminalUiFlow = defineWorkflow({
      name: "hub-panels-like",
      startAt: "scouts",
      nodes: {
        scouts: agent({
          agent: "claude",
          model: "sonnet",
          allowedTools: ["Read"],
          prompt: () => "Scout terminal UI panels",
        }),
        grant: humanDecision({
          audience: "operator",
          choices,
          request: () => ({
            title: "Grant edit scope?",
            subject: { ok: true },
            presentation: {
              schema: "pi-workflows.decision-presentation.v1",
              summary: "Grant scope?",
              blocks: [],
            },
          }),
        }),
        verify: action({
          effect: idempotentEffect("hub.verify"),
          run: ({ outputs }) => {
            const scoutReport = outputs.scouts as { targets: string[] };
            const grant = outputs.grant as { repo: string };
            return { ok: true, count: scoutReport.targets.length, repo: grant.repo };
          },
        }),
        done: compute({ run: () => ({ finished: true }) }),
      },
      edges: [
        { from: "scouts", to: "grant" },
        {
          from: "grant",
          switch: { on: "$.response.choice", cases: { approve: "verify", reject: "done" } },
        },
        { from: "verify", to: "done" },
      ],
    });

    const result = inspectWorkflow(terminalUiFlow);
    expect(result.verdict).toBe("NO BLOCKERS DETECTED");
    expect(result.suggestedProbeNodes).toEqual([]);
    expect(result.registry.find((r) => r.id === "F-028")?.status).toBe("NOT APPLICABLE");
    expect(result.registry.find((r) => r.id === "F-038/F-040")?.status).toBe("NOT APPLICABLE");

    const f035 = result.registry.find((r) => r.id === "F-035");
    expect(f035?.status).toBe("NOT APPLICABLE");
    expect(f035?.detail).toContain("verify");
    expect(f035?.detail).toContain("grant");
    expect(f035?.detail).toContain("scouts");

    const f037 = result.registry.find((r) => r.id === "F-037");
    expect(f037?.status).toBe("NOT APPLICABLE");
    expect(f037?.detail).toContain("verify");
  });

  it("allows guarded optional upstream reads without falsely blocking deterministic probes", () => {
    const guardedFlow = defineWorkflow({
      name: "guarded-prereqs",
      startAt: "prepare",
      maxSteps: 10,
      input: (raw) => raw,
      nodes: {
        prepare: compute({ run: ({ input }) => ({ repo: String(input) }) }),
        generate: agent({
          agent: "claude",
          model: "sonnet",
          allowedTools: [],
          prompt: () => "Generate change",
        }),
        apply: action({
          effect: manualEffect("guarded.apply"),
          run: () => ({ files: ["a.ts"] }),
        }),
        check: action({
          effect: idempotentEffect("guarded.check"),
          run: ({ outputs }) => {
            const { repo } = outputs.prepare as { repo: string };
            const testsOnly =
              outputs.repair && (outputs.apply as { files: string[] }).files.length === 1;
            const prev = outputs.check as { buildPassed?: boolean } | undefined;
            const results: string[] = [];
            results.push(repo);
            return { repo, testsOnly: Boolean(testsOnly), reused: Boolean(prev?.buildPassed) };
          },
        }),
        push: action({
          effect: idempotentEffect("guarded.push"),
          run: ({ outputs }) => ({ sha: (outputs.apply as { files: string[] }).files[0] }),
        }),
        browser: action({
          effect: idempotentEffect("guarded.browser"),
          run: ({ outputs }) => ({
            repo: (outputs.prepare as { repo: string }).repo,
            recheck: (outputs.assess as { recheck?: string } | undefined)?.recheck ?? null,
          }),
        }),
        assess: compute({ run: () => ({ route: "done" }) }),
        repair: agent({
          agent: "claude",
          model: "sonnet",
          allowedTools: ["Read", "Edit"],
          prompt: ({ results }) => `Repair error: ${results.check?.error ?? ""}`,
        }),
        done: compute({ run: () => ({ ok: true }) }),
      },
      edges: [
        { from: "prepare", to: "generate" },
        { from: "generate", to: "apply" },
        { from: "apply", to: "check" },
        {
          from: "check",
          switch: { on: "$result.outcome", cases: { ok: "browser", failed: "repair" } },
        },
        {
          from: "browser",
          switch: { on: "$result.outcome", cases: { ok: "assess", failed: "repair" } },
        },
        {
          from: "assess",
          switch: { on: "$.route", cases: { done: "push", repair: "repair" } },
        },
        { from: "push", to: "done" },
        { from: "repair", to: "check" },
      ],
    });

    const result = inspectWorkflow(guardedFlow);
    expect(result.verdict).toBe("INCOMPLETE");
    expect(result.suggestedProbeNodes).toEqual(["prepare", "check", "browser"]);
    expect(result.registry.find((r) => r.id === "F-035")?.status).toBe("NOT CHECKED");
    expect(result.registry.find((r) => r.id === "F-037")?.status).toBe("NOT CHECKED");
    expect(result.registry.find((r) => r.id === "F-038/F-040")?.status).toBe("NOT CHECKED");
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

  it("enforces optional --max-gates, --max-loops, and --no-manual-effects policies", () => {
    const bounded = inspectWorkflow(boundedRepairWorkflow(), { maxLoops: 0 });
    expect(bounded.verdict).toBe("UNFIT TO RUN");
    expect(
      bounded.findings.some((f) => f.code === "policy-max-loops" && f.severity === "error"),
    ).toBe(true);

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

describe("runWorkflowProbe", () => {
  it("catches invalid input (F-028), strict JSON undefined output (F-041), and check failures (F-035)", async () => {
    const validWf = defineWorkflow({
      name: "probe-valid",
      startAt: "prepare",
      maxSteps: 10,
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
        passingCheck: action({
          effect: idempotentEffect("probe.pass"),
          run: ({ outputs }) => ({
            repo: (outputs.prepare as { repo: string }).repo,
            failures: [],
            route: "done",
          }),
        }),
        browser: action({
          effect: idempotentEffect("probe.browser"),
          run: () => ({ ok: true }),
        }),
        repair: agent({
          agent: "claude",
          model: "sonnet",
          allowedTools: ["Read", "Edit"],
          prompt: ({ results }) => `Fix failure: ${results.passingCheck?.error ?? ""}`,
        }),
        done: compute({ run: () => ({ ok: true }) }),
      },
      edges: [
        { from: "prepare", to: "passingCheck" },
        {
          from: "passingCheck",
          switch: { on: "$result.outcome", cases: { ok: "browser", failed: "repair" } },
        },
        {
          from: "browser",
          switch: { on: "$result.outcome", cases: { ok: "done", failed: "repair" } },
        },
        {
          from: "repair",
          switch: { on: "$result.outcome", cases: { ok: "passingCheck", failed: "repair" } },
        },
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
      nodes: { badJson: compute({ run: () => ({ ok: true, missing: undefined }) }) },
      edges: [],
    });
    const badJsonProbe = await runWorkflowProbe(badJsonWf, { nodeIds: ["badJson"] });
    expect(badJsonProbe.steps[0]?.jsonRoundTrip).toBe("failed");

    // Live check returning failures[] fails F-035
    const redBaseWf = defineWorkflow({
      name: "probe-red-base",
      startAt: "failingCheck",
      nodes: {
        failingCheck: action({
          effect: idempotentEffect("probe.check"),
          run: () => ({ failures: ["74 tests failed on base"] }),
        }),
      },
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

  it("exits 3 on INCOMPLETE, 1 on UNFIT TO RUN, and 0 only when all checks pass", async () => {
    const clean = defineWorkflow({
      name: "clean-flow",
      startAt: "prepare",
      maxSteps: 10,
      input: (raw) => raw,
      nodes: {
        prepare: compute({ run: () => ({ repo: "/tmp" }) }),
        check: action({
          effect: idempotentEffect("clean.check"),
          run: ({ outputs }) => ({
            repo: (outputs.prepare as { repo: string }).repo,
            failures: [],
          }),
        }),
        browser: action({
          effect: idempotentEffect("clean.browser"),
          run: () => ({ ok: true }),
        }),
        repair: agent({
          agent: "claude",
          model: "sonnet",
          allowedTools: ["Read", "Edit"],
          prompt: ({ results }) => `Repair error: ${results.check?.error ?? ""}`,
        }),
        done: compute({ run: () => ({ done: true }) }),
      },
      edges: [
        { from: "prepare", to: "check" },
        {
          from: "check",
          switch: { on: "$result.outcome", cases: { ok: "browser", failed: "repair" } },
        },
        {
          from: "browser",
          switch: { on: "$result.outcome", cases: { ok: "done", failed: "repair" } },
        },
        {
          from: "repair",
          switch: { on: "$result.outcome", cases: { ok: "check", failed: "repair" } },
        },
      ],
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
    const noApprovals = () => undefined;

    // Static-only run -> INCOMPLETE -> exits non-zero (3)
    const codeIncomplete = await runCheckCommand(["clean", "--paths"], io, {
      loadApprovals: noApprovals,
      resolve: async () => ({
        definition: clean,
        source: { kind: "file", path: "/tmp/clean.workflow.ts", hash: "abc" },
        sources: [],
        sourceKind: "path",
      }),
    });
    expect(codeIncomplete).toBe(3);
    expect(stderr).toBe("");
    expect(stdout).toContain("Verdict:  INCOMPLETE — 4 of 5 applicable checks NOT RUN");

    // Full probe run -> NO BLOCKERS DETECTED -> exits 0
    stdout = "";
    const codePass = await runCheckCommand(["clean", "--run", "prepare,check,browser"], io, {
      loadApprovals: noApprovals,
      resolve: async () => ({
        definition: clean,
        source: { kind: "file", path: "/tmp/clean.workflow.ts", hash: "abc" },
        sources: [],
        sourceKind: "path",
      }),
    });
    expect(codePass).toBe(0);
    expect(stdout).toContain("Verdict:  NO BLOCKERS DETECTED");

    // Blockers -> UNFIT TO RUN -> exits 1
    stdout = "";
    const codeFail = await runCheckCommand(["sample", "--json"], io, {
      loadApprovals: noApprovals,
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

    // No-arg interactive picker picks item #1 (exits 3 on INCOMPLETE)
    stdout = "";
    stderr = "";
    const codePick = await runCheckCommand([], io, {
      isTty: true,
      loadApprovals: noApprovals,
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
    expect(codePick).toBe(3);
    expect(stdout).toContain("Workflow: clean-flow");
  });

  it("separates inapplicable probes in CLI output and supports --input without --run", async () => {
    const inputOnlyWorkflow = defineWorkflow({
      name: "terminal-input-only",
      startAt: "scout",
      input: (raw) => {
        if (!raw || typeof raw !== "object" || !("panel" in raw)) {
          throw new Error("panel is required");
        }
        return raw;
      },
      nodes: {
        scout: agent({
          agent: "claude",
          model: "sonnet",
          allowedTools: ["Read"],
          prompt: () => "Inspect terminal panel",
        }),
        verify: action({
          effect: idempotentEffect("panel.verify"),
          run: ({ outputs }) => {
            const { scout } = outputs;
            return { count: (scout as { items: string[] }).items.length };
          },
        }),
      },
      edges: [{ from: "scout", to: "verify" }],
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
    const resolve = async () => ({
      definition: inputOnlyWorkflow,
      source: { kind: "file" as const, path: "/tmp/panel.workflow.ts", hash: "xyz" },
      sources: [],
      sourceKind: "path" as const,
    });

    // Static check: only F-028 is NOT CHECKED; browser/worktree/verify are listed under Inapplicable Probes
    const codeStatic = await runCheckCommand(["panel"], io, {
      loadApprovals: () => undefined,
      resolve,
    });
    expect(codeStatic).toBe(3);
    expect(stderr).toBe("");
    expect(stdout).toContain("1 of 2 applicable checks NOT RUN (run with --input '{...}')");
    expect(stdout).not.toContain("--run verify");
    expect(stdout).toContain("Inapplicable Probes:");
    expect(stdout).toContain("NOT APPLICABLE");

    // Input-only probe clears F-028 without needing --run -> exits 0
    stdout = "";
    const codeInputOk = await runCheckCommand(["panel", "--input", '{"panel":"hub"}'], io, {
      loadApprovals: () => undefined,
      resolve,
    });
    expect(codeInputOk).toBe(0);
    expect(stdout).toContain("Verdict:  NO BLOCKERS DETECTED");
    expect(stdout).toContain("all 2 applicable check(s) passed (3 not applicable)");
  });
});
