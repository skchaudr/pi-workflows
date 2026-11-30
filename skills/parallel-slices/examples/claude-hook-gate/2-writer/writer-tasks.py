"""The task-generating slice for packet 1: a zero-tool writer turns the objective, the checked scout
facts and the pi-workflows source into a task packet for the Claude hook gate.

The writer contract (writer_spec, the two landed example packets) is the one the grok-build
packetgen-v2 runs used. Loading this file runs nothing.

    slices acp writer-tasks.py --model gemini-3.8-flash --thought-level high --dry-run
"""

import importlib.util
from pathlib import Path

HERE = Path(__file__).resolve().parent
PIW = HERE.parents[4]
# The generator and the example packets are copies of the grok-build task-scripts, kept here so this runs on any machine.
GROK = HERE / "vendor" / "grok-build"
_s = importlib.util.spec_from_file_location(
    "gen", GROK / "task-scripts/acpx-disclosure-review/packetgen-v2/gen-tasks.py"
)
gen = importlib.util.module_from_spec(_s)
_s.loader.exec_module(gen)

REPOS = {"piw": str(PIW), "grok": str(GROK)}
EX = "skills/parallel-slices/examples/claude-hook-gate/2-writer"
SYSTEM = gen.SYSTEM.replace("the repository map and excerpts", "the scout facts and excerpts")

SPEC = (
    gen.writer_spec(
        map_note="""The objective for your packet is in objective.md, with the coordinator's fixed
picks. scout-facts.md holds what two scouts found in the installed claude-agent-acp and Claude
Agent SDK, checked against that source; those paths are outside this repository and only the facts
are available. The attached pi-workflows files are whole files or the named line ranges. The
example packets are from another repository (grok-build, a Rust TUI); match their shape, not their
subject. This repository is TypeScript run with vitest.
""",
        contract="""- The Claude hook contract in exact terms: the settings entry the step writes (event
  names, matcher, command), the stdin fields the hook reads, and the exact stdout for allow, refuse
  with reason, push-back and let-stop, side by side with agy's.
- The settings-file lifecycle: what the step does when `.claude/settings.local.json` is absent,
  present, present but not valid JSON, or already holds hooks; and how teardown restores it.
""",
        sections=gen.SIX_SECTIONS,
    )
    .replace("`grok:<repo-relative path>#L<start>-<end>`", "`piw:<repo-relative path>#L<start>-<end>`")
    .replace("end at the line before the next item\nin the map", "end at its last line")
    .replace("is not in the map or the excerpts", "is not in the scout facts or the excerpts")
)

CONTEXT = [
    f"piw:{EX}/objective.md",
    f"piw:{EX}/scout-facts.md",
    "piw:src/server/agy-step-gate.ts",
    "piw:src/server/acpx-agy-hook.ts",
    "piw:src/server/acpx-executor.ts",
    "piw:src/workflows/schema.ts#L24-130",
    "piw:test/agy-step-gate.test.ts",
    "piw:test/acpx-executor.test.ts#L1-269",
    "piw:test/acpx-executor.test.ts#L731-922",
    *gen.EXAMPLES,
]

OUT = f"{EX}/claude-hook-gate.packet.md"
TASKS = [
    {
        "custom_id": "task-writer-claude-hook-gate",
        "context_files": CONTEXT,
        "output_files": [f"piw:{OUT}"],
        "prompt": f"Slice ID: task-writer-claude-hook-gate\n\n{SPEC.strip()}\n\n"
        f"Return exactly:\n=== FILE: {OUT} ===\n```markdown\n<complete packet file>\n```",
    }
]
