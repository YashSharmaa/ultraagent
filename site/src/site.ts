// The landing page's one script (LND2, OSS8). The page reads, works and links without it: the
// example chat stands at its last frame (the ask, the answer and what it made), every photograph
// stands in its place, and the action is in the hero and in the closing. With it, three things
// move, and none under reduced motion where it would only be motion: the chat plays its one story
// on a loop, only while it is on screen and the tab is in front; a chapter with two photographs
// marks the one on screen; and the action waits at the foot of the screen between the hero's and
// the closing's. And a moment after it starts it brings the story's photographs in ahead of the
// scroll, one at a time, unless the reader has asked to save data or is on a 2G connection;
// without it each photograph is fetched as the reader nears it. It sends nothing anywhere and
// stores nothing.

const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");

// The example chat. Each part carries the moment of the turn it arrives at (`data-at`, in
// milliseconds), the moment it leaves if it only passes through (`data-until`), and the class it
// takes (`data-as`, `in` unless it says). The turn's clock stands still while the chat is off
// screen, the tab is behind another, or a pointer rests on it.
const demo = document.querySelector<HTMLElement>("[data-demo]");
if (demo) {
  const turn = Number(demo.dataset.turn ?? "18000");
  const pace = 100;
  const beats = Array.from(
    demo.querySelectorAll<HTMLElement>("[data-at]"),
    (element) => ({
      element,
      from: Number(element.dataset.at),
      until: Number(element.dataset.until ?? turn),
      name: element.dataset.as ?? "in",
    })
  );
  // It starts at the hold, so the first frame the script shows is the last frame without one.
  let clock = turn - 1600;
  let onScreen = false;
  let held = false;
  let timer = 0;
  const draw = () => {
    for (const beat of beats)
      beat.element.classList.toggle(
        beat.name,
        clock >= beat.from && clock < beat.until
      );
    demo.classList.toggle("ending", clock >= turn - 900);
  };
  const sync = () => {
    const live = !reduce.matches;
    demo.classList.toggle("live", live);
    if (!live) {
      for (const beat of beats) beat.element.classList.remove(beat.name);
      demo.classList.remove("ending");
    }
    const run = live && onScreen && !document.hidden && !held;
    if (run && timer === 0) {
      draw();
      timer = window.setInterval(() => {
        clock = (clock + pace) % turn;
        draw();
      }, pace);
    } else if (!run && timer !== 0) {
      window.clearInterval(timer);
      timer = 0;
    }
  };
  new IntersectionObserver(
    (entries) => {
      onScreen = entries.some((entry) => entry.isIntersecting);
      sync();
    },
    { threshold: 0.35 }
  ).observe(demo);
  document.addEventListener("visibilitychange", sync);
  reduce.addEventListener("change", sync);
  // Someone reading it under the pointer holds it still until they move on.
  demo.addEventListener("pointerenter", (event) => {
    held = event.pointerType === "mouse";
    sync();
  });
  demo.addEventListener("pointerleave", () => {
    held = false;
    sync();
  });
}

// A chapter with two photographs: the line that names the one most on screen is marked.
for (const chapter of document.querySelectorAll<HTMLElement>(
  "[data-chapter]"
)) {
  const points = Array.from(
    chapter.querySelectorAll<HTMLElement>("[data-point]")
  );
  if (points.length < 2) continue;
  chapter.classList.add("tracking");
  const share = new Map<string, number>();
  const mark = () => {
    let most = -1;
    let first = points[0]?.dataset.point ?? "";
    for (const [shot, ratio] of share)
      if (ratio > most) {
        most = ratio;
        first = shot;
      }
    for (const point of points)
      point.classList.toggle("on", point.dataset.point === first);
  };
  const watch = new IntersectionObserver(
    (entries) => {
      for (const entry of entries)
        if (entry.target instanceof HTMLElement)
          share.set(entry.target.dataset.shot ?? "", entry.intersectionRatio);
      mark();
    },
    { threshold: [0, 0.2, 0.4, 0.6, 0.8, 1] }
  );
  for (const shot of chapter.querySelectorAll("[data-shot]"))
    watch.observe(shot);
  mark();
}

// The action at the foot of the screen: shown once the page has moved and neither the hero's
// action nor the closing's is on screen.
const acts = Array.from(document.querySelectorAll("main .act"));
if (document.querySelector("[data-dock]") && acts.length > 0) {
  const onScreen = new Set<Element>();
  const place = () => {
    document.documentElement.classList.toggle(
      "docked",
      onScreen.size === 0 && window.scrollY > 8
    );
  };
  const watch = new IntersectionObserver((entries) => {
    for (const entry of entries)
      if (entry.isIntersecting) onScreen.add(entry.target);
      else onScreen.delete(entry.target);
    place();
  });
  for (const act of acts) watch.observe(act);
}

// The photographs ahead of the scroll (OSS13). Each is lazy in the markup, so the browser asks for
// it only as the reader nears it, and on a slow route that is a wait they see. A second after this
// script starts, or when the page has loaded if that comes first, each photograph in page order is
// made eager, the next only when the one before has loaded or failed: strictly one at a time,
// behind the first paint, so each is there before the reader scrolls to it. One that stalls holds
// the rest back to what they were without the script, fetched as the reader nears them. Never
// when the reader has asked to save data or is on a 2G connection: there each waits for the
// scroll.
const link = "connection" in navigator ? navigator.connection : undefined;
const sparing =
  link instanceof EventTarget &&
  (("saveData" in link && link.saveData === true) ||
    ("effectiveType" in link && String(link.effectiveType).endsWith("2g")));
if (!sparing) {
  const bringIn = () => {
    const waiting = Array.from(
      document.querySelectorAll<HTMLImageElement>(
        '.shot picture img[loading="lazy"]'
      )
    );
    const next = () => {
      const photograph = waiting.shift();
      if (!photograph) return;
      photograph.loading = "eager";
      if (photograph.complete) {
        next();
        return;
      }
      let moved = false;
      const move = () => {
        if (moved) return;
        moved = true;
        next();
      };
      photograph.addEventListener("load", move, { once: true });
      photograph.addEventListener("error", move, { once: true });
    };
    next();
  };
  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    bringIn();
  };
  if (document.readyState === "complete") start();
  else {
    window.addEventListener("load", start, { once: true });
    window.setTimeout(start, 1000);
  }
}
