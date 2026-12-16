// The landing page's one script (LND2). The page reads, works and links without it, and then the
// example chat stands still at its last frame: the answer given and the page it made open. With
// it, the chat plays its one short story on a loop (a message in, the work, the answer, the page
// opening), only while it is on screen and the tab is in front, and never under reduced motion.
// Every frame of the loop is the same box: the parts of the story only fade and slide inside it,
// so nothing around it ever moves. It sends nothing anywhere and stores nothing.

const demo = document.querySelector<HTMLElement>("[data-demo]");
const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");

if (demo) {
  let onScreen = false;
  // Playing is the loop's own clock; paused holds it where it is, so it never jumps back.
  const sync = () => {
    if (reduce.matches) {
      demo.classList.remove("playing", "paused");
      return;
    }
    const run = onScreen && !document.hidden;
    if (run) demo.classList.add("playing");
    demo.classList.toggle("paused", !run);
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
    if (event.pointerType === "mouse") demo.classList.add("held");
  });
  demo.addEventListener("pointerleave", () => {
    demo.classList.remove("held");
  });
}
