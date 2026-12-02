what-we're-building.md

We're building a way to use coding agents across repos and harnesses while keeping the work legible from design through integration. At any point I should be able to see what we asked for, what ran, what came back, and what decision is mine.

Use agent exploration where the design is still open. Once a change has a clear contract, give the generator a bounded slice: the relevant context, what it owns, what it must return, and how we'll check it. Run independent slices in parallel. Stage the results for integration and independent review against the agreed behavior. A slice earns its keep when it wires in cleanly and passes those checks.

Pi Workflows coordinates steps, gates, and evidence. ACPX gives us a way to run and interact with agents across harnesses. Grok Build is the keyboard-driven surface where I want to inspect the work, follow its traces, and act on it. Keep the workflow and its state usable from other interfaces, too.

When you change one piece, name the handoff it affects and preserve the contracts on either side. If the work needs a cross-repo contract change, surface that decision before widening the task.
