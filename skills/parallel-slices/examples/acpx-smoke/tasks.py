"""Three-slice smoke run for `slices acp`: proves the acpx -> agy path works, builds nothing real.

  slices acp examples/acpx-smoke/tasks.py --dry-run --output /tmp/acpx-smoke_out   # renders packets, sends nothing
  slices acp examples/acpx-smoke/tasks.py --output /tmp/acpx-smoke_out             # sends three prompts

Each slice returns one tiny file, so a pass shows: the packet reached the model, the return parsed
(`=== FILE:` line plus one fence), and no tool call was made. Slice 1 has no context, slice 2 an excerpt,
slice 3 a shared interface pasted in the prompt. Returns are staged under --output, never into the repository.
"""
from pathlib import Path

REPOS = {"piw": str(Path(__file__).resolve().parents[4])}

SYSTEM = (
    "Use only this packet. Do not use tools, read or write files, or run commands. "
    "Return only the file asked for, in the format given."
)

SHARED_INTERFACE = """```ts
export interface Greeting {
  name: string;
  formal: boolean;
}
```"""

TASKS = [
    {
        "custom_id": "smoke-echo",
        "prompt": (
            "Write a TypeScript module that exports `echo(text: string): string`, returning `text` unchanged.\n"
            "Return this complete file only, as the line below followed by one ts code fence:\n"
            "=== FILE: smoke/echo.ts ==="
        ),
        "output_files": ["piw:smoke/echo.ts"],
    },
    {
        "custom_id": "smoke-excerpt",
        "prompt": (
            "The attached excerpt is the start of a README. Write a Markdown file that lists each heading in the "
            "excerpt, one bullet per heading, in order, and nothing else.\n"
            "Return this complete file only, as the line below followed by one markdown code fence:\n"
            "=== FILE: smoke/headings.md ==="
        ),
        "context_files": ["piw:README.md#L1-30"],
        "output_files": ["piw:smoke/headings.md"],
    },
    {
        "custom_id": "smoke-interface",
        "prompt": (
            "Use exactly this interface; import it from `./types`, do not redefine it:\n"
            + SHARED_INTERFACE
            + "\nWrite a TypeScript module that exports `greet(g: Greeting): string`. "
            "It returns `Good day, <name>.` when `formal` is true and `Hi <name>!` otherwise.\n"
            "Return this complete file only, as the line below followed by one ts code fence:\n"
            "=== FILE: smoke/greet.ts ==="
        ),
        "output_files": ["piw:smoke/greet.ts"],
    },
]
