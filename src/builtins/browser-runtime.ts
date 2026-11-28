import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Host, Runtime, toBytes, type Diagnostic, type Json } from "psychoscript";

/** Cap strings and arrays below pi-workflows prompt evidence ceilings (4,000 chars / 64 items). */
export const MAX_SNAPSHOT_TEXT_CHARS = 3_500;
export const MAX_INSPECT_ALL_ITEMS = 32;
export const DEFAULT_ALLOWED_HOSTS = ["127.0.0.1", "localhost"] as const;

export type ElementStyles = {
  backgroundColor: string;
  color: string;
  borderRadius: string;
  height: string;
  padding: string;
  fontSize: string;
  fontWeight: string;
};

export type ElementInspection = {
  exists: boolean;
  tagName: string;
  text: string;
  rawHref: string | null;
  href: string | null;
  value: string | null;
  className: string;
  styles: ElementStyles | null;
};

export type ElementSummary = {
  text: string;
  rawHref: string | null;
  href: string | null;
  className: string;
};

export type ClickResult = {
  url: string;
  hash: string;
  title: string;
  headingText: string;
  targetInView: boolean;
};

export type BrowserDriver = {
  open: (url: string, signal: AbortSignal) => Promise<{ url: string; title: string }>;
  snapshot: (selector: string | undefined, signal: AbortSignal) => Promise<string>;
  inspect: (selector: string, signal: AbortSignal) => Promise<ElementInspection>;
  inspectAll: (selector: string, limit: number, signal: AbortSignal) => Promise<ElementSummary[]>;
  click: (selector: string, signal: AbortSignal) => Promise<ClickResult>;
  fill: (selector: string, value: string, signal: AbortSignal) => Promise<{ filled: boolean }>;
  screenshot: (
    name: string,
    artifactDir: string,
    signal: AbortSignal,
  ) => Promise<{ name: string; path: string }>;
  close: () => Promise<void>;
};

export type CheckpointPromptData = {
  readonly checkpointId: string;
  readonly title: string;
  readonly summary: string;
  readonly details: string;
};

export type GateReply = {
  readonly choice: string;
  readonly note: string;
};

export type SegmentExecutionRequest =
  | {
      kind: "start";
      script: string;
      bindings?: Record<string, Json> | undefined;
      allowedHosts?: readonly string[] | undefined;
      artifactDir: string;
      timeoutMs?: number | undefined;
      signal?: AbortSignal | undefined;
      driver: BrowserDriver;
    }
  | {
      kind: "resume";
      stepIndex: number;
      snapshotPath: string;
      resumedCheckpointId: string;
      gateReply: GateReply;
      bindings?: Record<string, Json> | undefined;
      allowedHosts?: readonly string[] | undefined;
      artifactDir: string;
      timeoutMs?: number | undefined;
      signal?: AbortSignal | undefined;
      driver: BrowserDriver;
    };

export type SegmentExecutionOutcome =
  | {
      route: "checkpoint";
      stepIndex: number;
      snapshotPath: string;
      snapshotBytes: number;
      snapshotSha256: string;
      checkpoint: CheckpointPromptData;
      auditLogPath: string;
      auditEntriesAdded: number;
    }
  | {
      route: "completed";
      stepIndex: number;
      output: Json;
      logs: readonly string[];
      auditLogPath: string;
      auditEntriesAdded: number;
    }
  | {
      route: "failed";
      stepIndex: number;
      error: Diagnostic | { kind: string; message: string };
      auditLogPath: string;
      auditEntriesAdded: number;
    };

/** Validate plain-JS guest code with Psychoscript's bytecode compiler before opening a browser. */
export function validatePsychoscriptSource(
  code: string,
): { ok: true } | { ok: false; error: Diagnostic } {
  const probe = Runtime.make();
  const compiled = probe.compile(code);
  return compiled.ok ? { ok: true } : { ok: false, error: compiled.error };
}

export function assertAllowedUrl(rawUrl: string, allowedHosts: readonly string[]): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw Host.fail("InvalidUrl", `Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw Host.fail("DisallowedProtocol", `Only http/https URLs are permitted: ${rawUrl}`);
  }
  if (parsed.username || parsed.password) {
    throw Host.fail("DisallowedCredentials", "Embedded URL credentials are not permitted");
  }
  const allowed = allowedHosts.some((host) => host.toLowerCase() === parsed.hostname.toLowerCase());
  if (!allowed) {
    throw Host.fail(
      "DisallowedHost",
      `Host "${parsed.hostname}" is outside allowedHosts (${allowedHosts.join(", ")})`,
      [...allowedHosts],
    );
  }
  return parsed;
}

/**
 * Execute one bounded segment of a Psychoscript browser program.
 * Any `await operator.checkpoint(...)` inside the script suspends the VM to bytes on disk
 * so `pi-workflows` can park at a durable `humanDecision` gate and resume the next segment
 * with all prior JS variables preserved in VM memory.
 */
export async function executeBrowserSegment(
  request: SegmentExecutionRequest,
): Promise<SegmentExecutionOutcome> {
  const stepIndex = request.kind === "start" ? 1 : request.stepIndex;
  const allowedHosts = request.allowedHosts?.length ? request.allowedHosts : DEFAULT_ALLOWED_HOSTS;
  const timeoutMs = request.timeoutMs ?? 60_000;
  mkdirSync(request.artifactDir, { recursive: true });
  const auditLogPath = join(request.artifactDir, "psychoscript-audit.jsonl");

  let entriesAdded = 0;
  const logAudit = (fn: string, args: unknown, extra: Record<string, unknown> = {}) => {
    entriesAdded += 1;
    appendFileSync(
      auditLogPath,
      `${JSON.stringify({
        ts: new Date().toISOString(),
        stepIndex,
        fn,
        args,
        ...extra,
      })}\n`,
    );
  };

  let activeProgram: ReturnType<Runtime["program"]> | null = null;
  let capturedCheckpoint: CheckpointPromptData | null = null;
  const resumedId = request.kind === "resume" ? request.resumedCheckpointId : null;
  const gateReply = request.kind === "resume" ? request.gateReply : null;
  const configBindings: Json = request.bindings ?? {};

  const wrapAsync = <T extends Json>(
    name: string,
    impl: (args: readonly unknown[], signal: AbortSignal) => Promise<T>,
    idempotent: boolean,
  ) =>
    Host.fn(
      async (args, call) => {
        const startedAt = Date.now();
        try {
          const value = await impl(args, call.signal);
          logAudit(name, args, { durationMs: Date.now() - startedAt, ok: true });
          return value;
        } catch (error) {
          logAudit(name, args, {
            durationMs: Date.now() - startedAt,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
          throw error;
        }
      },
      { type: "async", idempotent },
    );

  const runtime = Runtime.make({
    limits: { timeoutMs, maxOutputBytes: 64_000 },
    globals: () => ({
      config: configBindings,
      browser: {
        open: wrapAsync(
          "browser.open",
          async ([url], signal) => {
            const checked = assertAllowedUrl(String(url ?? ""), allowedHosts);
            return await request.driver.open(checked.href, signal);
          },
          true,
        ),
        snapshot: wrapAsync(
          "browser.snapshot",
          async ([selector], signal) => {
            const raw = await request.driver.snapshot(
              typeof selector === "string" && selector.trim() ? selector.trim() : undefined,
              signal,
            );
            return raw.length > MAX_SNAPSHOT_TEXT_CHARS
              ? `${raw.slice(0, MAX_SNAPSHOT_TEXT_CHARS)}\n...[truncated]`
              : raw;
          },
          true,
        ),
        inspect: wrapAsync(
          "browser.inspect",
          async ([selector], signal) =>
            await request.driver.inspect(String(selector ?? ""), signal),
          true,
        ),
        inspectAll: wrapAsync(
          "browser.inspectAll",
          async ([selector, limit], signal) => {
            const cap =
              typeof limit === "number" && Number.isFinite(limit)
                ? Math.max(1, Math.min(MAX_INSPECT_ALL_ITEMS, Math.floor(limit)))
                : MAX_INSPECT_ALL_ITEMS;
            return await request.driver.inspectAll(String(selector ?? ""), cap, signal);
          },
          true,
        ),
        click: wrapAsync(
          "browser.click",
          async ([selector], signal) => await request.driver.click(String(selector ?? ""), signal),
          false,
        ),
        fill: wrapAsync(
          "browser.fill",
          async ([selector, value], signal) =>
            await request.driver.fill(String(selector ?? ""), String(value ?? ""), signal),
          false,
        ),
        screenshot: wrapAsync(
          "browser.screenshot",
          async ([name], signal) =>
            await request.driver.screenshot(
              String(name ?? `step-${stepIndex}`),
              request.artifactDir,
              signal,
            ),
          true,
        ),
      },
      operator: {
        checkpoint: Host.durableFn<CheckpointPromptData>({
          start: ([raw]) => {
            const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
            const data: CheckpointPromptData = {
              checkpointId: `cp-${stepIndex}-${randomUUID().slice(0, 8)}`,
              title:
                typeof record.title === "string" && record.title.trim()
                  ? record.title.trim()
                  : `Browser checkpoint #${stepIndex}`,
              summary:
                typeof record.summary === "string" && record.summary.trim()
                  ? record.summary.trim()
                  : "Review browser progress before continuing.",
              details:
                typeof record.details === "string"
                  ? record.details.slice(0, MAX_SNAPSHOT_TEXT_CHARS)
                  : record.details !== undefined
                    ? JSON.stringify(record.details).slice(0, MAX_SNAPSHOT_TEXT_CHARS)
                    : "",
            };
            logAudit("operator.checkpoint.start", [raw], { checkpointId: data.checkpointId });
            return data;
          },
          wait: (data) => {
            if (resumedId && gateReply && data.checkpointId === resumedId) {
              const reply: GateReply = { choice: gateReply.choice, note: gateReply.note };
              logAudit("operator.checkpoint.resumed", [], {
                checkpointId: data.checkpointId,
                choice: reply.choice,
              });
              return reply;
            }
            capturedCheckpoint = data;
            logAudit("operator.checkpoint.suspend", [], { checkpointId: data.checkpointId });
            setTimeout(() => {
              activeProgram?.suspend().catch(() => {});
            }, 5);
            return new Promise<never>(() => {});
          },
          cancel: () => {},
        }),
      },
    }),
  });

  try {
    if (request.kind === "start") {
      const compiled = runtime.compile(request.script);
      if (!compiled.ok) {
        return {
          route: "failed",
          stepIndex,
          error: compiled.error,
          auditLogPath,
          auditEntriesAdded: entriesAdded,
        };
      }
      activeProgram = runtime.program(compiled.compiled);
    } else {
      const diskBytes = readFileSync(request.snapshotPath);
      activeProgram = runtime.resume(new Uint8Array(diskBytes));
    }

    const outcome = await activeProgram.run(
      request.signal ? { signal: request.signal } : undefined,
    );
    if (outcome.ok === "suspended") {
      const checkpoint = capturedCheckpoint ?? {
        checkpointId: `cp-${stepIndex}`,
        title: `Browser checkpoint #${stepIndex}`,
        summary: "Program suspended.",
        details: "",
      };
      const bytes = toBytes(outcome.state);
      const snapshotPath = join(request.artifactDir, `segment-${stepIndex}.snapshot.bin`);
      writeFileSync(snapshotPath, bytes);
      const snapshotSha256 = createHash("sha256").update(bytes).digest("hex");
      logAudit("vm.snapshot_saved", [], {
        snapshotPath,
        snapshotBytes: bytes.byteLength,
        snapshotSha256,
      });
      return {
        route: "checkpoint",
        stepIndex,
        snapshotPath,
        snapshotBytes: bytes.byteLength,
        snapshotSha256,
        checkpoint,
        auditLogPath,
        auditEntriesAdded: entriesAdded,
      };
    }

    if (outcome.ok === true) {
      return {
        route: "completed",
        stepIndex,
        output: outcome.value,
        logs: outcome.logs ?? [],
        auditLogPath,
        auditEntriesAdded: entriesAdded,
      };
    }

    return {
      route: "failed",
      stepIndex,
      error: outcome.error,
      auditLogPath,
      auditEntriesAdded: entriesAdded,
    };
  } catch (error) {
    return {
      route: "failed",
      stepIndex,
      error: {
        kind: error instanceof Error ? error.name : "HostError",
        message: error instanceof Error ? error.message : String(error),
      },
      auditLogPath,
      auditEntriesAdded: entriesAdded,
    };
  }
}

type MinimalWebSocket = {
  onopen: (() => void) | null;
  onerror: ((err: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  send: (payload: string) => void;
  close: () => void;
};

const NativeWebSocket = (
  globalThis as unknown as { WebSocket: new (url: string) => MinimalWebSocket }
).WebSocket;

export type CdpDriverOptions = {
  cdpHttpUrl?: string | undefined;
  chromeExecutablePath?: string | undefined;
};

export async function createCdpBrowserDriver(
  options: CdpDriverOptions = {},
): Promise<BrowserDriver> {
  let ownedChrome: ChildProcess | null = null;
  let ownedProfileDir: string | null = null;
  let cdpHttpUrl = options.cdpHttpUrl?.replace(/\/$/, "") ?? "";
  let createdTargetOnSharedBrowser = false;

  if (!cdpHttpUrl) {
    ownedProfileDir = mkdtempSync(join(tmpdir(), "piw-chrome-"));
    const port = 49600 + Math.floor(Math.random() * 300);
    const executable =
      options.chromeExecutablePath ??
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    ownedChrome = spawn(
      executable,
      [
        "--headless=new",
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${ownedProfileDir}`,
        "--window-size=1440,1024",
        "--no-first-run",
        "--no-default-browser-check",
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "ignore"] },
    );
    cdpHttpUrl = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${cdpHttpUrl}/json/version`);
        if (res.ok) break;
      } catch {
        // Still booting
      }
      await new Promise((r) => setTimeout(r, 150));
    }
  } else {
    createdTargetOnSharedBrowser = true;
  }

  let pageTarget: { id: string; webSocketDebuggerUrl: string } | undefined;
  if (createdTargetOnSharedBrowser) {
    const res = await fetch(`${cdpHttpUrl}/json/new?about:blank`, { method: "PUT" }).catch(
      () => null,
    );
    if (res?.ok) {
      pageTarget = (await res.json()) as { id: string; webSocketDebuggerUrl: string };
    } else {
      // Browsers like terminal-browser manage tabs externally and reject /json/new;
      // attach to the most recently opened page target without closing it on exit.
      createdTargetOnSharedBrowser = false;
      const list = (await (await fetch(`${cdpHttpUrl}/json/list`)).json()) as Array<{
        id: string;
        type: string;
        webSocketDebuggerUrl: string;
      }>;
      const pages = list.filter((entry) => entry.type === "page" && entry.webSocketDebuggerUrl);
      pageTarget = pages.at(-1);
    }
  } else {
    const list = (await (await fetch(`${cdpHttpUrl}/json/list`)).json()) as Array<{
      id: string;
      type: string;
      webSocketDebuggerUrl: string;
    }>;
    pageTarget = list.find((entry) => entry.type === "page");
  }
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error(`No debuggable page target available at ${cdpHttpUrl}`);
  }

  const targetId = pageTarget.id;
  const ws = new NativeWebSocket(pageTarget.webSocketDebuggerUrl);
  let nextMsgId = 1;
  const pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();

  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = (err) => reject(err instanceof Error ? err : new Error("CDP WebSocket error"));
  });

  ws.onmessage = (event) => {
    const msg = JSON.parse(String(event.data)) as {
      id?: number;
      result?: Record<string, unknown>;
      error?: { message: string };
    };
    if (msg.id !== undefined) {
      const waiter = pending.get(msg.id);
      if (waiter) {
        pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(msg.error.message));
        else waiter.resolve(msg.result ?? {});
      }
    }
  };

  const send = (method: string, params: Record<string, unknown> = {}) => {
    const id = nextMsgId++;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  };

  const evalJson = async <T>(expression: string): Promise<T> => {
    const res = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const details = res.exceptionDetails as { text?: string };
      throw new Error(`Browser eval error: ${details.text ?? "unknown"}`);
    }
    const result = res.result as { value?: T } | undefined;
    return result?.value as T;
  };

  await send("Page.enable");
  await send("Runtime.enable");
  if (!createdTargetOnSharedBrowser) {
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 1024,
      deviceScaleFactor: 2,
      mobile: false,
    });
  }

  return {
    async open(url) {
      await send("Page.navigate", { url });
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const ready = await evalJson<boolean>(`(() => {
          if (document.readyState !== "complete") return false;
          const mainOrBody = document.querySelector("main") ?? document.body;
          const textLen = (mainOrBody?.innerText ?? "").trim().length;
          return textLen > 20 || location.href === "about:blank";
        })()`);
        if (ready) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      await new Promise((r) => setTimeout(r, 600));
      return await evalJson<{ url: string; title: string }>(
        `({ url: location.href, title: document.title })`,
      );
    },

    async snapshot(selector) {
      const selJson = JSON.stringify(selector ?? "body");
      return await evalJson<string>(`(() => {
        const root = document.querySelector(${selJson}) ?? document.body;
        const nodes = Array.from(root.querySelectorAll("h1,h2,h3,a,button,input,select,textarea,[role='status']"));
        return nodes.slice(0, 60).map((el) => {
          const tag = el.tagName.toLowerCase();
          const href = el.getAttribute("href");
          const name = el.getAttribute("name");
          const text = (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 120);
          return \`<\${tag}\${href ? \` href="\${href}"\` : ""}\${name ? \` name="\${name}"\` : ""}> \${text}\`;
        }).join("\\n");
      })()`);
    },

    async inspect(selector) {
      const selJson = JSON.stringify(selector);
      return await evalJson<ElementInspection>(`(() => {
        const el = document.querySelector(${selJson});
        if (!el) {
          return {
            exists: false, tagName: "", text: "", rawHref: null, href: null,
            value: null, className: "", styles: null,
          };
        }
        const cs = getComputedStyle(el);
        return {
          exists: true,
          tagName: el.tagName.toLowerCase(),
          text: (el.textContent || "").trim(),
          rawHref: el.getAttribute("href"),
          href: "href" in el && typeof el.href === "string" ? el.href : null,
          value: "value" in el && typeof el.value === "string" ? el.value : null,
          className: typeof el.className === "string" ? el.className : "",
          styles: {
            backgroundColor: cs.backgroundColor,
            color: cs.color,
            borderRadius: cs.borderRadius,
            height: cs.height,
            padding: cs.padding,
            fontSize: cs.fontSize,
            fontWeight: cs.fontWeight,
          },
        };
      })()`);
    },

    async inspectAll(selector, limit) {
      const selJson = JSON.stringify(selector);
      return await evalJson<ElementSummary[]>(`(() => {
        return Array.from(document.querySelectorAll(${selJson})).slice(0, ${limit}).map((el) => ({
          text: (el.textContent || "").trim(),
          rawHref: el.getAttribute("href"),
          href: "href" in el && typeof el.href === "string" ? el.href : null,
          className: typeof el.className === "string" ? el.className : "",
        }));
      })()`);
    },

    async click(selector) {
      const selJson = JSON.stringify(selector);
      const meta = await evalJson<{
        found: boolean;
        rawHref: string;
        resolvedHref: string;
      }>(`(() => {
        const el = document.querySelector(${selJson});
        if (!el) return { found: false, rawHref: "", resolvedHref: "" };
        const rawHref = el.getAttribute("href") ?? "";
        const resolvedHref = "href" in el && typeof el.href === "string" ? el.href : "";
        el.click();
        return { found: true, rawHref, resolvedHref };
      })()`);
      if (!meta.found) {
        throw Host.fail("ElementNotFound", `No element matched selector: ${selector}`);
      }
      const isHash = meta.rawHref.startsWith("#") && meta.rawHref.length > 1;
      const hashSelJson = JSON.stringify(meta.rawHref);
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 150));
        const settled = await evalJson<boolean>(`(() => {
          if (${isHash}) {
            const target = document.querySelector(${hashSelJson});
            if (!target) return location.hash === ${hashSelJson};
            const r = target.getBoundingClientRect();
            return location.hash === ${hashSelJson} && r.top < window.innerHeight * 0.9 && r.bottom > 0;
          }
          return document.readyState === "complete" && (${JSON.stringify(meta.resolvedHref)} === "" || location.href === ${JSON.stringify(meta.resolvedHref)});
        })()`);
        if (settled) break;
      }
      await new Promise((r) => setTimeout(r, 350));
      return await evalJson<ClickResult>(`(() => {
        const target = ${isHash} ? document.querySelector(${hashSelJson}) : document.body;
        const r = target ? target.getBoundingClientRect() : null;
        const h1 = document.querySelector("h1");
        return {
          url: location.href,
          hash: location.hash,
          title: document.title,
          headingText: h1 ? (h1.textContent || "").trim() : "",
          targetInView: r ? r.top < window.innerHeight && r.bottom > 0 : false,
        };
      })()`);
    },

    async fill(selector, value) {
      const selJson = JSON.stringify(selector);
      const valJson = JSON.stringify(value);
      return await evalJson<{ filled: boolean }>(`(() => {
        const el = document.querySelector(${selJson});
        if (!el) return { filled: false };
        const proto = el instanceof HTMLTextAreaElement
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (setter) setter.call(el, ${valJson});
        else el.value = ${valJson};
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { filled: true };
      })()`);
    },

    async screenshot(name, artifactDir) {
      const safeName = name.replace(/[^a-zA-Z0-9_-]/g, "") || "screenshot";
      const path = join(artifactDir, `${safeName}.png`);
      const shot = (await send("Page.captureScreenshot", { format: "png" })) as { data: string };
      writeFileSync(path, Buffer.from(shot.data, "base64"));
      return { name: safeName, path };
    },

    async close() {
      ws.close();
      if (createdTargetOnSharedBrowser) {
        await fetch(`${cdpHttpUrl}/json/close/${targetId}`).catch(() => {});
      }
      if (ownedChrome) {
        ownedChrome.kill("SIGTERM");
        await new Promise((r) => setTimeout(r, 150));
      }
      if (ownedProfileDir) {
        rmSync(ownedProfileDir, { recursive: true, force: true });
      }
    },
  };
}
