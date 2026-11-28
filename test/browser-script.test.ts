import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { BrowserDriver } from "../src/builtins/browser-runtime.js";
import browserScriptWorkflow, {
  browserCheckpointChoices,
  createBrowserScriptWorkflow,
  validateSubmittedBrowserScript,
} from "../src/builtins/browser-script.workflow.js";
import {
  createHumanDecisionRequest,
  validateHumanDecisionResponse,
  type WorkflowActionContext,
  type WorkflowNodeContext,
} from "../src/workflows/index.js";

function makeFakeDriver(
  pages: Record<string, { title: string; ctaHref: string; styleBg: string }>,
): {
  driver: BrowserDriver;
  visitedUrls: string[];
} {
  let currentUrl = "about:blank";
  const visitedUrls: string[] = [];

  const currentPage = () =>
    pages[currentUrl] ?? { title: "Fallback", ctaHref: "#book", styleBg: "rgb(245, 198, 84)" };

  return {
    visitedUrls,
    driver: {
      async open(url) {
        currentUrl = url;
        visitedUrls.push(url);
        return { url, title: currentPage().title };
      },
      async snapshot() {
        return `<a href="${currentPage().ctaHref}">Free 15-minute consultation</a>`;
      },
      async inspect(selector) {
        const page = currentPage();
        return {
          exists: selector === ".hero-actions a",
          tagName: "a",
          text: "Free 15-minute consultation",
          rawHref: page.ctaHref,
          href: page.ctaHref.startsWith("http") ? page.ctaHref : `${currentUrl}${page.ctaHref}`,
          value: null,
          className: "btn-gold",
          styles: {
            backgroundColor: page.styleBg,
            color: "rgb(15, 23, 42)",
            borderRadius: "12px",
            height: "48px",
            padding: "0px 24px",
            fontSize: "16px",
            fontWeight: "600",
          },
        };
      },
      async inspectAll() {
        return [
          {
            text: "Schedule a consultation",
            rawHref: "/#book",
            href: "/#book",
            className: "nav",
          },
        ];
      },
      async click() {
        const href = currentPage().ctaHref;
        if (href.startsWith("http")) currentUrl = href;
        return {
          url: href.startsWith("http") ? href : `${currentUrl}${href}`,
          hash: href.startsWith("#") ? href : "",
          title: currentPage().title,
          headingText: currentPage().title,
          targetInView: true,
        };
      },
      async fill() {
        return { filled: true };
      },
      async screenshot(name, artifactDir) {
        return { name, path: join(artifactDir, `${name}.png`) };
      },
      async close() {},
    },
  };
}

const baseNodeContext = (
  input: unknown,
  outputs: Record<string, unknown> = {},
): WorkflowNodeContext => ({
  state: { runId: "multi-step-fixture" } as WorkflowNodeContext["state"],
  input,
  results: {},
  signal: new AbortController().signal,
  outputs,
});

const actionContext = (
  input: unknown,
  outputs: Record<string, unknown> = {},
): WorkflowActionContext => ({
  ...baseNodeContext(input, outputs),
  effect: { type: "psychoscript.browser-segment", idempotencyKey: "fixture", recovery: "manual" },
  publishUpdate: async (update) => ({
    updateId: "u1",
    seq: 1,
    at: new Date().toISOString(),
    type: update.type,
    key: update.key,
  }),
});

describe("browser-script built-in workflow", () => {
  it("loops run_segment <-> operator_gate for N-step Psychoscript checkpoints", () => {
    expect(browserScriptWorkflow.startAt).toBe("route_entry");
    const segmentEdge = browserScriptWorkflow.edges.find((edge) => edge.from === "run_segment");
    expect(segmentEdge && "switch" in segmentEdge ? segmentEdge.switch.cases : null).toEqual({
      checkpoint: "operator_gate",
      completed: "finish",
      failed: "blocked_node",
    });

    const gateEdge = browserScriptWorkflow.edges.find((edge) => edge.from === "operator_gate");
    expect(gateEdge && "switch" in gateEdge ? gateEdge.switch.cases : null).toEqual({
      continue: "run_segment",
      continue_with_note: "run_segment",
      stop: "stopped_node",
    });
  });

  it("compiles submitted scripts with Psychoscript and rejects invalid syntax", () => {
    const valid = validateSubmittedBrowserScript({
      route: "ready",
      script: `const x = await browser.open("http://127.0.0.1:4173/"); return x;`,
      summary: "Open local preview",
    });
    expect(valid.route).toBe("ready");

    expect(() =>
      validateSubmittedBrowserScript({
        route: "ready",
        script: `export const broken: string = 123;`,
      }),
    ).toThrow(/Psychoscript compile rejected script/);
  });

  it("executes a 3-segment (2-checkpoint) run preserving memory across suspends", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "piw-multistep-browser-"));
    try {
      const fake = makeFakeDriver({
        "http://127.0.0.1:4173/": {
          title: "Unconfigured Home",
          ctaHref: "#book",
          styleBg: "rgb(245, 198, 84)",
        },
        "http://127.0.0.1:4174/": {
          title: "Configured Home",
          ctaHref: "http://127.0.0.1:4175/consult-call-preview",
          styleBg: "rgb(245, 198, 84)",
        },
        "http://127.0.0.1:4175/consult-call-preview": {
          title: "Local Consult Call Preview Destination",
          ctaHref: "",
          styleBg: "rgb(255, 255, 255)",
        },
      });

      const testWorkflow = createBrowserScriptWorkflow({
        driverFactory: async () => fake.driver,
      });

      const multiStepScript = `
        await browser.open(config.siteAUrl);
        const siteA = await browser.inspect(".hero-actions a");
        const gate1 = await operator.checkpoint({
          title: "Step 1 complete: Site A inspected",
          summary: "Supply the configured preview URL to continue.",
          details: siteA.rawHref
        });

        await browser.open(gate1.note);
        const siteB = await browser.inspect(".hero-actions a");
        const stylesMatch = JSON.stringify(siteA.styles) === JSON.stringify(siteB.styles);
        const gate2 = await operator.checkpoint({
          title: "Step 2 complete: Styles verified across states",
          summary: "Confirm clicking the configured CTA destination.",
          details: { siteAHref: siteA.rawHref, siteBHref: siteB.rawHref, stylesMatch: stylesMatch }
        });

        const clicked = await browser.click(".hero-actions a");
        return {
          siteAHref: siteA.rawHref,
          siteBHref: siteB.rawHref,
          stylesMatch: stylesMatch,
          gate1Choice: gate1.choice,
          gate2Choice: gate2.choice,
          finalTitle: clicked.headingText
        };
      `;

      if (!testWorkflow.input) throw new Error("Expected input parser");
      const input = testWorkflow.input({
        task: "3-step Consult Call verification",
        script: multiStepScript,
        allowedHosts: ["127.0.0.1"],
        bindings: { siteAUrl: "http://127.0.0.1:4173/" },
        artifactDir: tmp,
      });

      const outputs: Record<string, unknown> = {};
      outputs.route_entry = await testWorkflow.nodes.route_entry.run(
        baseNodeContext(input, outputs),
      );

      // Segment 1 -> Checkpoint 1
      const seg1 = (await testWorkflow.nodes.run_segment.run(
        actionContext(input, outputs),
      )) as Record<string, unknown>;
      expect(seg1.route).toBe("checkpoint");
      expect(seg1.stepIndex).toBe(1);
      outputs.run_segment = seg1;

      const contract = testWorkflow.nodes.operator_gate.humanDecision;
      if (!contract) throw new Error("Expected humanDecision contract");
      const req1 = createHumanDecisionRequest({
        runId: "multi-step-fixture",
        workflowName: "browser-script",
        nodeId: "operator_gate",
        attemptId: "attempt-1",
        contract: { audience: "operator", choices: browserCheckpointChoices },
        prompt: await contract.request(baseNodeContext(input, outputs)),
      });
      expect(req1.title).toBe("Step 1 complete: Site A inspected");
      outputs.operator_gate = validateHumanDecisionResponse(req1, {
        choice: "continue_with_note",
        input: { note: "http://127.0.0.1:4174/" },
      });

      // Segment 2 -> Checkpoint 2
      const seg2 = (await testWorkflow.nodes.run_segment.run(
        actionContext(input, outputs),
      )) as Record<string, unknown>;
      expect(seg2.route).toBe("checkpoint");
      expect(seg2.stepIndex).toBe(2);
      outputs.run_segment = seg2;

      const req2 = createHumanDecisionRequest({
        runId: "multi-step-fixture",
        workflowName: "browser-script",
        nodeId: "operator_gate",
        attemptId: "attempt-2",
        contract: { audience: "operator", choices: browserCheckpointChoices },
        prompt: await contract.request(baseNodeContext(input, outputs)),
      });
      expect(req2.title).toBe("Step 2 complete: Styles verified across states");
      outputs.operator_gate = validateHumanDecisionResponse(req2, { choice: "continue" });

      // Segment 3 -> Completed with siteA + siteB still in VM memory
      const seg3 = (await testWorkflow.nodes.run_segment.run(
        actionContext(input, outputs),
      )) as Record<string, unknown>;
      expect(seg3.route).toBe("completed");
      expect(seg3.stepIndex).toBe(3);
      outputs.run_segment = seg3;

      const finished = (await testWorkflow.nodes.finish.run(
        baseNodeContext(input, outputs),
      )) as Record<string, unknown>;
      expect(finished.status).toBe("completed");
      expect(finished.segmentsExecuted).toBe(3);
      expect(finished.output).toEqual({
        siteAHref: "#book",
        siteBHref: "http://127.0.0.1:4175/consult-call-preview",
        stylesMatch: true,
        gate1Choice: "continue_with_note",
        gate2Choice: "continue",
        finalTitle: "Local Consult Call Preview Destination",
      });

      const auditText = await readFile(String(finished.auditLogPath), "utf8");
      expect(auditText).toContain('"fn":"vm.snapshot_saved"');
      expect(auditText).toContain('"fn":"browser.click"');
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("enforces allowedHosts confinement inside Psychoscript", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "piw-host-guard-"));
    try {
      const fake = makeFakeDriver({});
      const testWorkflow = createBrowserScriptWorkflow({
        driverFactory: async () => fake.driver,
      });
      if (!testWorkflow.input) throw new Error("Expected input parser");
      const input = testWorkflow.input({
        task: "Attempt disallowed external host",
        script: `return await browser.open("https://evil.example.org/phish");`,
        allowedHosts: ["127.0.0.1"],
        artifactDir: tmp,
      });
      const seg = (await testWorkflow.nodes.run_segment.run(actionContext(input))) as {
        route: string;
        error: { kind: string; message: string };
      };
      expect(seg.route).toBe("failed");
      expect(seg.error.kind).toBe("DisallowedHost");
      expect(fake.visitedUrls).toEqual([]);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
