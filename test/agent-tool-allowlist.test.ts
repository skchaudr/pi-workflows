import { describe, expect, it, vi } from "vitest";
import { compileWorkflowDefinition } from "../src/workflows/composition.js";
import {
  agent,
  assistantMessage,
  compute,
  defineWorkflow,
  includeWorkflow,
} from "../src/workflows/definition.js";
import { WorkflowEngine } from "../src/workflows/engine.js";
import { createDefinitionSnapshot, WorkflowRunStore } from "../src/workflows/store.js";
import type { AgentStepRequest, WorkflowNodeContext } from "../src/workflows/types.js";
import { makeStateDatabasePath, ScriptedExecutor } from "./helpers.js";

describe("agent tool allowlists", () => {
  it.each(
    ["read", [""], ["read", "read"], ["workflow"], ["read", 1], ["bash; rm"]].map(
      (allowedTools) => ({ allowedTools }),
    ),
  )("rejects malformed or ambiguous names: $allowedTools", ({ allowedTools }) => {
    expect(() => agent({ prompt: () => "Inspect", allowedTools: allowedTools as never })).toThrow(
      /allowedTools/,
    );
  });

  it("passes the exact allowlist in the durable request and prompt", async () => {
    const executor = new ScriptedExecutor().respond("inspect", {
      output: { inspected: true },
    });
    const workflow = defineWorkflow({
      name: "restricted-agent",
      startAt: "inspect",
      nodes: {
        inspect: agent({ prompt: () => "Inspect", allowedTools: ["read", "list_sessions"] }),
      },
      edges: [],
    });
    const { state } = await new WorkflowEngine({
      executor,
      databasePath: await makeStateDatabasePath("restricted-agent"),
    }).run(workflow, {});
    expect(state.status).toBe("completed");
    expect(executor.requests[0]?.contract.allowedTools).toEqual(["read", "list_sessions"]);
    expect(executor.requests[0]?.prompt).toContain(
      'permits only these tools: ["read","list_sessions"]',
    );
  });

  it("passes maxToolCalls in the request, the prompt and the definition snapshot", async () => {
    const executor = new ScriptedExecutor().respond("scout", { output: { found: true } });
    const workflow = defineWorkflow({
      name: "capped-agent",
      startAt: "scout",
      nodes: {
        scout: agent({
          prompt: () => "Find it",
          agent: "agy",
          allowedTools: ["read_file"],
          maxToolCalls: 15,
        }),
      },
      edges: [],
    });
    expect(createDefinitionSnapshot(workflow).nodes.scout).toMatchObject({ maxToolCalls: 15 });
    const { state } = await new WorkflowEngine({
      executor,
      databasePath: await makeStateDatabasePath("capped-agent"),
    }).run(workflow, {});
    expect(state.status).toBe("completed");
    expect(executor.requests[0]?.contract.maxToolCalls).toBe(15);
    expect(executor.requests[0]?.prompt).toContain("allows at most 15 tool calls");
    expect(executor.requests[0]?.prompt).toContain("A rejected call comes back with the reason");
  });

  it("works out maxToolCalls when the step starts, from calls earlier steps reported", async () => {
    const calls = (toolCalls: number) => async (request: AgentStepRequest) => {
      const accepted = await request.accept({ done: true });
      return { output: accepted.ok ? accepted.value : undefined, toolCalls };
    };
    const executor = new ScriptedExecutor().respond("integrate", calls(25), calls(15));
    const used = (context: WorkflowNodeContext) =>
      context.state.steps.reduce((sum, step) => sum + (step.toolCalls ?? 0), 0);
    const workflow = defineWorkflow({
      name: "approved-budget",
      startAt: "grant",
      nodes: {
        grant: compute({ run: () => ({ calls: 40 }) }),
        integrate: agent({
          prompt: () => "Integrate",
          agent: "claude",
          session: "main",
          allowedTools: ["Read"],
          maxToolCalls: (context) =>
            (context.outputs.grant as { calls: number }).calls - used(context),
        }),
        verify: compute({ run: (context) => ({ left: 40 - used(context) }) }),
        done: compute({ run: () => ({}) }),
      },
      edges: [
        { from: "grant", to: "integrate" },
        { from: "integrate", to: "verify" },
        { from: "verify", switch: { on: "$.left", cases: { 15: "integrate", 0: "done" } } },
      ],
    });
    expect(createDefinitionSnapshot(workflow).nodes.integrate).not.toHaveProperty("maxToolCalls");
    const store = new WorkflowRunStore(await makeStateDatabasePath("approved-budget"));
    const { state, runId } = await new WorkflowEngine({ executor, store }).run(workflow, {});
    expect(state.status).toBe("completed");
    expect(executor.requests.map((request) => request.contract.maxToolCalls)).toEqual([40, 15]);
    expect(executor.requests[1]?.prompt).toContain("allows at most 15 tool calls");
    // A server that restarts between the two reads the same count back.
    const saved = store.readRunState(runId)!;
    expect(saved.steps.map((step) => step.toolCalls)).toEqual([
      undefined,
      25,
      undefined,
      15,
      undefined,
      undefined,
    ]);
    store.close();
  });

  it("fails the step when a computed maxToolCalls has nothing left, starting nothing", async () => {
    const executor = new ScriptedExecutor().respond("integrate", { output: {} });
    const workflow = defineWorkflow({
      name: "spent-budget",
      startAt: "integrate",
      nodes: {
        integrate: agent({
          prompt: () => "Integrate",
          agent: "claude",
          allowedTools: ["Read"],
          maxToolCalls: () => 0,
        }),
      },
      edges: [],
    });
    const { state } = await new WorkflowEngine({
      executor,
      databasePath: await makeStateDatabasePath("spent-budget"),
    }).run(workflow, {});
    expect(state.status).toBe("failed");
    expect(state.error).toContain("integrate maxToolCalls returned 0");
    expect(executor.requests).toHaveLength(0);
  });

  it.each([false, true])(
    "preserves restrictions in child graphs and their definition snapshots (assistant=%s)",
    (assistant) => {
      const child = defineWorkflow({
        name: "restricted-child",
        startAt: "inspect",
        nodes: {
          inspect: assistant
            ? agent({
                prompt: () => "Inspect",
                allowedTools: ["read"],
                expectedOutput: assistantMessage(),
              })
            : agent({ prompt: () => "Inspect", allowedTools: ["read"] }),
        },
        edges: [],
        exits: { done: { from: "inspect", validate: (value: unknown) => value } },
      });
      const parent = defineWorkflow({
        name: "restricted-parent",
        startAt: "start",
        nodes: {
          start: compute({ run: () => ({}) }),
        },
        includes: { child: includeWorkflow(child) },
        edges: [{ from: "start", to: "child" }],
      });
      const compiled = compileWorkflowDefinition(parent);
      expect(compiled.nodes["child/inspect"]).toMatchObject({ allowedTools: ["read"] });
      const snapshot = createDefinitionSnapshot(compiled);
      expect(snapshot.nodes["child/inspect"]).toMatchObject({ allowedTools: ["read"] });
      child.nodes.inspect.allowedTools = [];
      expect(createDefinitionSnapshot(compileWorkflowDefinition(parent))).not.toEqual(snapshot);
    },
  );

  it("fails before calling an executor that cannot enforce restrictions", async () => {
    const runAgentStep = vi.fn();
    const workflow = defineWorkflow({
      name: "unsupported-allowlist",
      startAt: "inspect",
      nodes: {
        inspect: agent({ prompt: () => "Inspect", allowedTools: [] }),
      },
      edges: [],
    });
    const { state } = await new WorkflowEngine({
      executor: { runAgentStep },
      databasePath: await makeStateDatabasePath("unsupported-allowlist"),
    }).run(workflow, {});
    expect(state.status).toBe("failed");
    expect(state.error).toContain("cannot enforce the agent tool allowlist");
    expect(runAgentStep).not.toHaveBeenCalled();
  });
});
