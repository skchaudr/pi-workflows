/**
 * Dry render: runs a workflow (default scouts.workflow.ts) through the real engine with an executor
 * that only records each agent step's prompt and contract, then writes <step>.prompt.md beside the
 * workflow file. The acpx executor appends TOOL_NOTE to the text it sends; it is added here the
 * same way. No model runs.
 *
 *   npx tsx render-prompts.ts [workflow file]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WorkflowEngine } from "../../../../../src/workflows/engine.js";
import type { AgentStepExecutor } from "../../../../../src/workflows/types.js";
const workflowPath = path.resolve(
  process.argv[2] ?? path.join(path.dirname(new URL(import.meta.url).pathname), "scouts.workflow.ts"),
);
const workflow = (await import(workflowPath)).default;
const here = path.dirname(workflowPath);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "scout-render-"));
const TOOL_NOTE =
  'The `workflow` tool named above is served by the MCP server "workflow". Your client may list it as workflow__workflow or mcp__workflow__workflow; call that tool, not any built-in tool with a similar name.';

const executor: AgentStepExecutor = {
  async runAgentStep(request) {
    const { nodeId, allowedTools, maxToolCalls } = request.contract;
    const node = workflow.nodes[nodeId] as { agent?: string; model?: string };
    const header = `<!-- step ${nodeId}: agent ${node.agent}, model ${node.model}, allowedTools ${JSON.stringify(allowedTools)}, maxToolCalls ${maxToolCalls} -->\n\n`;
    fs.writeFileSync(path.join(here, `${nodeId}.prompt.md`), `${header}${request.prompt}\n\n${TOOL_NOTE}\n`);
    const accepted = await request.accept({ rendered: true });
    if (!accepted.ok) throw new Error(accepted.error);
    return { output: accepted.value };
  },
};

const { state } = await new WorkflowEngine({
  executor,
  databasePath: path.join(scratch, "state.sqlite"),
}).run(workflow, { outDir: scratch });
console.log(state.status, "prompts written; scratch", scratch);
