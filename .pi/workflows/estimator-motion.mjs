import { resolve } from "node:path";

const choices = [
  ["type", "ecosystem-koi-pond", "[data-size]"],
  ["size", "large", "[data-budget]"],
  ["budget", "10-25", '[placeholder="Your name"]'],
];

// Seek the live animation, so screenshot latency can't move the ring out of frame.
async function sample(target, kind) {
  return target.evaluate(async (el, kind) => {
    await new Promise(requestAnimationFrame);
    const animations = el.getAnimations({ subtree: true }).filter((a) => {
      const { activeDuration } = a.effect.getComputedTiming();
      if (!Number.isFinite(activeDuration) || activeDuration === 0) return false;
      const frames = a.effect.getKeyframes();
      // A step fade is a running CSS animation. Hover transitions and the modal's finished
      // open fade-in are not, and counted as false reduced-motion fades in the run 3 precheck.
      if (kind === "fade")
        return (
          a instanceof CSSAnimation &&
          a.playState === "running" &&
          frames.some((f) => f.opacity !== undefined)
        );
      return (
        /rip|ring/i.test(a.animationName ?? "") ||
        (frames.some((f) => f.opacity !== undefined) &&
          frames.some((f) => f.scale !== undefined || /scale/.test(f.transform ?? "")))
      );
    });
    for (const a of animations) {
      const { delay, activeDuration } = a.effect.getComputedTiming();
      a.pause();
      a.currentTime = delay + activeDuration / 2;
    }
    const visibleRing =
      kind === "ripple" &&
      [...el.querySelectorAll(".rip, [data-ripple], [class*=ripple]")].some((ring) =>
        ring.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      );
    return animations.length > 0 || visibleRing;
  }, kind);
}

async function settle(root) {
  await root.evaluate(async (el) => {
    const animations = el.getAnimations({ subtree: true });
    for (const a of animations) {
      if (a.playState === "paused" && Number.isFinite(a.effect.getComputedTiming().endTime))
        a.finish();
    }
    await Promise.allSettled(
      animations
        .filter((a) => Number.isFinite(a.effect.getComputedTiming().endTime))
        .map((a) => a.finished),
    );
  });
}

async function exercise(root, width, reduced, save) {
  const touch = width === 390;
  const activate = (target) => (touch ? target.tap() : target.click());
  const observations = [];
  const hover = {};
  async function measureHover(target, subject, property) {
    await target.scrollIntoViewIfNeeded();
    const measure = () =>
      subject.evaluate((el, prop) => el.getBoundingClientRect()[prop], property);
    const before = await measure();
    await target.hover();
    await settle(target);
    return (await measure()) - before;
  }
  await root.waitFor();
  await settle(root);
  for (const [key, value, nextSelector] of choices) {
    const choice = root.locator(`[data-${key}="${value}"]`).first();
    const next = root.locator('[data-act="next"]').first();
    if (!touch && key === "type") {
      hover.photoWidthChange = await measureHover(choice, choice.locator("img").first(), "width");
      await save("hover-photo", choice);
    }
    await activate(choice);
    const ripple = await sample(choice, "ripple");
    if (!reduced) await save(key + "-ripple", choice);
    await settle(root);
    if (!touch && key === "type") {
      hover.buttonLift = -(await measureHover(next, next, "top"));
      await save("hover-continue", next.locator(".."));
    }
    await activate(next);
    await root.locator(nextSelector).first().waitFor({ state: "attached" });
    const fade = await sample(root, "fade");
    if (!reduced) await save(key + "-transition", root);
    await settle(root);
    observations.push({ key, ripple, fade, ...(key === "type" && !touch ? { hover } : {}) });
  }
  return observations;
}

export async function motionPasses(browser, reference, url, directory) {
  const pairs = [];
  const defects = [];
  const passes = [];
  for (const [width, reduced] of [
    [1440, false],
    [390, false],
    [390, true],
  ]) {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      isMobile: width === 390,
      hasTouch: width === 390,
      reducedMotion: reduced ? "reduce" : "no-preference",
    });
    // The site's "Your estimate is ready." toast covers Start over and blocked run 2. Hide toasts.
    await context.addInitScript(() =>
      addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = "[data-sonner-toaster] { display: none !important; }";
        document.head.append(style);
      }),
    );
    try {
      const run = async (root, side) =>
        exercise(root, width, reduced, async (name, target) => {
          const prefix = resolve(directory, width + "-" + name);
          const files = [prefix + "-reference.png", prefix + "-implementation.png"];
          await target.screenshot({ path: files[side], animations: "allow" });
          if (side === 1) pairs.push(files);
        });
      const expected = reduced ? null : await run(await reference(await context.newPage()), 0);
      const page = await context.newPage();
      await page.goto(new URL("/?estimate", url).href);
      const actual = await run(page.locator("[data-estimator]"), 1);
      passes.push({ width, reduced, expected, actual });
      for (const [i, step] of actual.entries()) {
        for (const effect of ["ripple", "fade"]) {
          if (reduced && step[effect])
            defects.push(`Reduced motion: ${step.key} still shows ${effect}`);
          if (expected?.[i][effect] && !step[effect])
            defects.push(`${width}px: missing ${step.key} ${effect}`);
        }
      }
    } finally {
      await context.close();
    }
  }
  return { pairs, passes, defects };
}
