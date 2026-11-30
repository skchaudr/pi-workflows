/**
 * Dry render: runs scouts.workflow.ts through the real engine with an executor that only records
 * each agent step's prompt and contract, then writes <step>.prompt.md beside this file. The acpx
 * executor appends TOOL_NOTE to the text it sends; it is added here the same way. No model runs.
 *
 *   npx tsx render-prompts.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WorkflowEngine } from "../../../../../src/workflows/engine.js";
import type { AgentStepExecutor } from "../../../../../src/workflows/types.js";
import workflow from "./scouts.workflow.ts";

const here = path.dirname(new URL(import.meta.url).pathname);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "scout-render-"));
const TOOL_NOTE =
  'The `workflow` tool named above is served by the MCP server "workflow". Your client may list it as workflow__workflow or mcp__workflow__workflow; call that tool, not any built-in tool with a similar name.';

const executor: AgentStepExecutor = {
  async runAgentStep(request) {
    const { nodeId, allowedTools, maxToolCalls } = request.contract;
    const header = `<!-- step ${nodeId}: agent agy, model gemini-3.8-flash, allowedTools ${JSON.stringify(allowedTools)}, maxToolCalls ${maxToolCalls} -->\n\n`;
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
