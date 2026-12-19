// Run from the Aqua checkout, using its own Vite and Playwright dependencies.
import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, resolve } from "node:path";
import { motionPasses } from "./estimator-motion.mjs";

const require = createRequire(resolve("package.json"));
const { chromium } = require("@playwright/test");
const [directory, deployment, recheck] = process.argv.slice(2);
const mock = "https://estimator.test/";
const pond = "ecosystem-koi-pond";
const photos = new Map(globSync("public/**/*.webp").map((file) => [basename(file), file]));
for (const slug of [
  "basalt-column-fountainscape",
  "pondless-stream-garden",
  "soquel-courtyard-pond",
]) {
  photos.set("gal-" + slug + "-800.webp", "public/gallery/" + slug + "/gallery-01-800.webp");
}

async function reference(page) {
  await page.route(mock + "**", (route) => {
    const name = basename(new URL(route.request().url()).pathname);
    if (!name)
      return route.fulfill({
        path: "docs/specs/2026-12-18-estimator-rework-mockup.html",
        contentType: "text/html",
      });
    const slug = name.match(/^our-(.+)-480\.webp$/)?.[1];
    const file = slug ? "public/gallery/" + slug + "/gallery-01-480.webp" : photos.get(name);
    return file ? route.fulfill({ path: file }) : route.abort();
  });
  await page.goto(mock);
  return page.locator("#m");
}

const pick = (root, key, value) =>
  root
    .locator("[data-" + key + '="' + value + '"]')
    .first()
    .click();
const next = (root) => pick(root, "act", "next");
async function submit(root) {
  await root.getByPlaceholder("Your name", { exact: true }).fill("Taylor");
  await root.getByPlaceholder("your@email.com", { exact: true }).fill("taylor@example.test");
  await next(root);
}
async function choose(root, [type, size, budget]) {
  const service = type === "maintenance";
  await pick(root, "type", type);
  await next(root);
  await pick(root, service ? "mf" : "size", size);
  await next(root);
  await pick(root, service ? "freq" : "budget", budget);
  await next(root);
}

async function result(root) {
  await root.locator(".hero .range:visible, [data-range]:visible").first().waitFor();
  return root.evaluate((el) => {
    const ref = el.id === "m";
    const text = (node) => node.innerText.replace(/\s+/g, " ").trim();
    const links = (node) => [...node.querySelectorAll("a")].map((a) => new URL(a.href).pathname);
    const gallery = el.querySelector(ref ? ".hero .ours" : "[data-gallery]");
    return {
      range: text(el.querySelector(ref ? ".hero .range" : "[data-range]")),
      over: text(el).includes("That's above the budget you picked."),
      gallery: gallery ? links(gallery) : [],
      cards: [...el.querySelectorAll(ref ? ".fit" : "[data-card]")].map((card) => ({
        choice: card.querySelector("[data-fit]").dataset.fit,
        price: text(card).match(/\$[\d,]+\s*–\s*\$[\d,]+/)?.[0],
        closest: /closest to your budget/i.test(text(card)),
        links: links(card),
      })),
    };
  });
}

async function matrix(ref, site) {
  const options = (key) =>
    ref
      .locator("[data-" + key + "]")
      .evaluateAll((nodes, k) => nodes.map((n) => n.dataset[k]), key);
  let count = 0;
  for (const type of await options("type")) {
    const service = type === "maintenance";
    await pick(ref, "type", type);
    await next(ref);
    const sizes = await options(service ? "mf" : "size");
    await pick(ref, "act", "restart");
    for (const size of sizes) {
      await pick(ref, "type", type);
      await next(ref);
      await pick(ref, service ? "mf" : "size", size);
      await next(ref);
      const budgets = await options(service ? "freq" : "budget");
      await pick(ref, "act", "restart");
      for (const budget of budgets) {
        const scenario = [type, size, budget];
        await Promise.all([choose(ref, scenario).then(() => submit(ref)), choose(site, scenario)]);
        const [expected, actual] = await Promise.all([result(ref), result(site)]);
        assert.deepEqual(actual, expected, scenario.join("/"));
        count++;
        await Promise.all([
          pick(ref, "act", "restart"),
          site.getByRole("button", { name: /start over/i }).click(),
        ]);
      }
    }
  }
  assert.equal(count, 78);
  return count;
}

async function screenshot(root, path) {
  const page = root.page();
  await root.evaluate(async (el) => {
    const images = [...el.querySelectorAll("img")].filter((i) => i.getClientRects().length);
    for (const img of images) img.loading = "eager";
    await Promise.all([document.fonts.ready, ...images.map((i) => i.decode())]);
    el.scrollTop = 0;
  });
  const viewport = page.viewportSize();
  // Expand the viewport vertically to include the entire scrolling result.
  const height = await root.evaluate((el) => el.scrollHeight);
  await page.setViewportSize({
    ...viewport,
    height: Math.max(viewport.height, Math.ceil(height / 0.9) + 10),
  });
  await root.screenshot({ path, animations: "disabled" });
  await page.setViewportSize(viewport);
}

async function pairsAndJourney(page, ref, url, leads) {
  const pairs = [];
  await page.goto(new URL("/?estimate", url).href);
  const site = page.locator("[data-estimator]");
  for (const width of [1440, 390]) {
    const viewport = { width, height: 900 };
    await Promise.all([page.setViewportSize(viewport), ref.page().setViewportSize(viewport)]);
    const pair = async (name) => {
      const prefix = resolve(directory, width + "-" + name);
      const files = [prefix + "-reference.png", prefix + "-implementation.png"];
      await Promise.all([screenshot(ref, files[0]), screenshot(site, files[1])]);
      pairs.push(files);
    };
    await pair("features");
    const screens = [
      ["pond", pond, "large", "10-25"],
      ["swim", "swim-pond", "large", "50-100"],
      ["rain", "rainwater", "large", "10-25"],
      ["within", "pondless", "medium", "10-25"],
      ["maintenance", "maintenance", "pond", "monthly"],
    ];
    for (const [name, ...scenario] of screens) {
      for (const root of [ref, site]) {
        await pick(root, "type", scenario[0]);
        await next(root);
      }
      if (name === "pond") await pair("sizes");
      for (const root of [ref, site]) {
        await pick(root, name === "maintenance" ? "mf" : "size", scenario[1]);
        await next(root);
        await pick(root, name === "maintenance" ? "freq" : "budget", scenario[2]);
        await next(root);
      }
      if (name === "pond") await pair("contact");
      const submitted = leads.length + 1;
      await Promise.all([submit(ref), submit(site)]);
      assert.deepEqual(await result(site), await result(ref));
      await pair(name);
      if (name === "pond") {
        assert.equal(leads.length, submitted);
        assert.match(leads.at(-1).estimatorDetails, /Large/);
        for (const [key, value] of [
          ["size", "small"],
          ["budget", "5-10"],
          ["budget", "10-25"],
          ["size", "large"],
          ["fit", "pondless|medium"],
        ]) {
          await Promise.all([pick(ref, key, value), pick(site, key, value)]);
          assert.deepEqual(await result(site), await result(ref));
        }
        await page.waitForFunction(
          () => document.querySelector("[data-estimator]").scrollTop === 0,
        );
        await pick(site, "act", "book");
        const description = page.locator("#contact-description");
        await description.waitFor();
        await page.waitForFunction(() =>
          document.querySelector("#contact-description").value.includes("Medium"),
        );
        assert.match(await description.inputValue(), /Pondless/);
        assert.equal(leads.length, submitted);
        await page.goto(new URL("/?estimate", url).href);
      } else await site.getByRole("button", { name: /start over/i }).click();
      await pick(ref, "act", "restart");
    }
  }
  return pairs;
}

// The site's "Your estimate is ready." toast covers Start over and blocked run 2. Hide toasts.
function hideToasts() {
  addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = "[data-sonner-toaster] { display: none !important; }";
    document.head.append(style);
  });
}

await mkdir(directory, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
let server;
try {
  if (!deployment) {
    const { preview } = require("vite");
    server = await preview({
      configFile: false,
      logLevel: "silent",
      preview: { host: "127.0.0.1", port: 0 },
    });
  }
  const url = deployment || server.resolvedUrls.local[0];
  let cases = 0;
  let pairs = [];
  if (recheck !== "motion") {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    await context.addInitScript(hideToasts);
    const ref = await reference(await context.newPage());
    const page = await context.newPage();
    const leads = [];
    await page.route("**/api/contact", (route) => {
      leads.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    });
    await page.goto(new URL("/?estimate=review", url).href);
    cases = await matrix(ref, page.locator("[data-estimator]"));
    assert.equal(leads.length, 0);
    pairs = await pairsAndJourney(page, ref, url, leads);
    await context.close();
  }
  if (deployment) {
    console.log(JSON.stringify({ cases, pairs }));
  } else {
    const motion =
      recheck === "static"
        ? { pairs: [], passes: [], defects: [] }
        : await motionPasses(browser, reference, url, directory);
    console.log(JSON.stringify({ cases, pairs, motion }));
  }
} finally {
  await browser.close();
  server?.httpServer.close();
}
