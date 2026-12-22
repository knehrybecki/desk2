// A short film that ends as the page itself: its three shapes become Desk's icon above the download button.
// Every shape has one animation over the whole film, so any moment can be shown (seek) and resizing keeps the time.
(() => {
  const LENGTH = 15.4;
  const $ = (q) => document.querySelector(q), $$ = (q) => [...document.querySelectorAll(q)];
  const film = $(".film"), skip = $("#skip");
  const OUT = "cubic-bezier(.2,.8,.2,1)", MOVE = "cubic-bezier(.7,0,.2,1)";
  let animations = [], time = 0, frame = 0, started = 0;

  /** steps: [second, styles, easing towards the next one]. */
  function track(el, steps) {
    const all = [[0, steps[0][1], "linear"], ...steps, [LENGTH, steps.at(-1)[1]]];
    const a = el.animate(all.map(([t, style, easing = "linear"]) => ({ ...style, easing, offset: Math.min(1, t / LENGTH) })), { duration: LENGTH * 1000, fill: "both" });
    a.pause();
    animations.push(a);
  }
  const show = (el, from, to, dy = 0) => track(el, [
    [from, { opacity: 0, transform: `translateY(${dy}px)` }, OUT], [from + 0.45, { opacity: 1, transform: "none" }],
    ...(to ? [[to, { opacity: 1, transform: "none" }], [to + 0.3, { opacity: 0, transform: `translateY(${-dy / 2}px)` }]] : []),
  ]);

  function build() {
    animations.forEach((a) => a.cancel());
    animations = [];
    // The film fills the first screen; on a small one the page below it is longer.
    const stage = film.getBoundingClientRect(), w = stage.width, h = stage.height, tall = h > w;
    const u = tall ? Math.min(w / 9, h / 15) : Math.min(w / 16, h / 9);
    film.style.setProperty("--u", `${u}px`);
    /** Middle and size in units from the middle of the screen; r: corner radius in pixels, or all four. */
    const box = (x, y, bw, bh, r, more = "") => ({
      width: `${bw * u}px`, height: `${bh * u}px`, borderRadius: [].concat(r).map((v) => `${v}px`).join(" "),
      transform: `translate(-50%,-50%) translate(${x * u}px,${y * u}px) ${more}`,
    });

    // The icon is measured, so the film ends exactly where the page has it.
    const slot = $(".logo").getBoundingClientRect(), k = slot.width / 1024;
    const middle = [slot.left - stage.left + slot.width / 2 - w / 2, slot.top - stage.top + slot.height / 2 - h / 2];
    const mark = (x, y, bw, bh, r) => box((middle[0] + x * k) / u, (middle[1] + y * k) / u, bw * k / u, bh * k / u, r.map((v) => v * k));

    // 1. "Hej Desk": a voice wakes up.
    const orb = (x, y, s) => box(x, y, s, s, [s * u, s * u, s * u, s * u]);
    const top = tall ? -3 : -1.7;
    const place = tall ? [[0, -3.9], [0, 0], [0, 3.9]] : [[-5, 0.2], [0, 0.2], [5, 0.2]];
    const edge = tall ? 1.4 : 1.2;
    const talk = [];
    // 2. The words of the task: the voice moves with each of them.
    const asked = $$(".ask span");
    asked.forEach((_, i) => talk.push([2.3 + i * 0.21, orb(0, top, 1.75), "ease-out"], [2.38 + i * 0.21, orb(0, top, 2.1), "ease-in"]));
    const call = tall ? [0, 4, 8, 5.5] : [4, 1.45, 6.8, 5];
    const face = [call[0] - call[2] / 2 + 0.95, call[1] - call[3] / 2 + 0.9];
    track($(".petal"), [
      [0.1, orb(0, top, 0.01), OUT], [0.8, orb(0, top, 1.9), "ease-in-out"], [1.25, orb(0, top, 2.15), "ease-in-out"], [1.8, orb(0, top, 1.75), "ease-in-out"],
      ...talk,
      [4.75, orb(0, top, 1.75), MOVE],
      // 3. The same light carries the work from one agent to the next.
      [5.3, orb(place[0][0], place[0][1] - edge, 0.42)], [6.1, orb(place[0][0], place[0][1] - edge, 0.42), MOVE],
      [6.7, orb(place[1][0], place[1][1] - edge, 0.42)], [7.5, orb(place[1][0], place[1][1] - edge, 0.42), MOVE],
      [8.1, orb(place[2][0], place[2][1] - edge, 0.42)], [9, orb(place[2][0], place[2][1] - edge, 0.42), MOVE],
      // 5. It is the voice that calls.
      [9.9, orb(face[0], face[1], 0.9), "ease-in-out"], [10.4, orb(face[0], face[1], 1.06), "ease-in-out"], [10.9, orb(face[0], face[1], 0.9), "ease-in-out"], [11.6, orb(face[0], face[1], 1.04), "ease-in-out"], [12.2, orb(face[0], face[1], 0.9)], [13.2, orb(face[0], face[1], 0.9), MOVE],
      [14.3, mark(135.5, -146, 253, 258, [10, 112, 10, 10])],
    ]);
    track($(".eye"), [[0.5, { transform: "translate(-50%,-50%) scale(0)" }, OUT], [1.1, { transform: "translate(-50%,-50%) scale(1)" }]]);

    $$(".hello span").forEach((el, i) => show(el, 0.7 + i * 0.35, 1.85, u * 0.25));
    asked.forEach((el, i) => show(el, 2.3 + i * 0.21, 4.7, u * 0.18));

    // 3. The night: three agents, 23:00 to 6:00.
    show($(".clock"), 5, 8.8);
    place.forEach(([x, y], i) => {
      const el = $(`.s${i + 1}`), at = 5 + i * 1.4, size = tall ? [6.4, 2.3] : [3.9, 2];
      track(el, [
        [at, { ...box(x, y, ...size, u * 0.28, "scale(.86)"), opacity: 0 }, OUT], [at + 0.5, { ...box(x, y, ...size, u * 0.28), opacity: 1 }],
        [8.85, { ...box(x, y, ...size, u * 0.28), opacity: 1 }, "ease-in"], [9.25, { ...box(x, y, ...size, u * 0.28, "scale(.94)"), opacity: 0 }],
      ]);
      track(el.querySelector(".doing"), [[at + 0.95, { opacity: 1 }], [at + 1.1, { opacity: 0 }]]);
      track(el.querySelector(".done"), [[at + 1.1, { opacity: 0 }], [at + 1.3, { opacity: 1 }]]);
    });
    [[0, 1, 6.1], [1, 2, 7.5]].forEach(([a, b, at], i) => {
      const [p, q] = [place[a], place[b]], half = tall ? 1.15 : 1.95;
      const where = tall ? box(0, (p[1] + q[1]) / 2, 0.05, q[1] - p[1] - 2 * half, 0) : box((p[0] + q[0]) / 2, p[1], q[0] - p[0] - 2 * half, 0.05, 0);
      const none = tall ? "scaleY(0)" : "scaleX(0)";
      track($(`.w${i + 1}`), [[at, { ...where, transform: `${where.transform} ${none}`, opacity: 1 }, MOVE], [at + 0.6, { ...where, transform: `${where.transform} scale(1)`, opacity: 1 }], [8.85, { ...where, transform: `${where.transform} scale(1)`, opacity: 1 }], [9.1, { ...where, transform: `${where.transform} scale(1)`, opacity: 0 }]]);
    });

    // 4. Desk itself. Its window becomes the white slab of the icon.
    const win = tall ? [0, -2.4, 8.4, 5.25] : [-0.9, -0.35, 11.6, 7.25];
    track($(".slab"), [
      [8.9, { ...box(win[0], win[1] + 1.6, win[2], win[3], u * 0.2, "perspective(1400px) rotateX(24deg) scale(.82)"), opacity: 0 }, OUT],
      [9.9, { ...box(...win, u * 0.2, "perspective(1400px) rotateX(0deg) scale(1)"), opacity: 1 }],
      [13.2, { ...box(...win, u * 0.2, "perspective(1400px) rotateX(0deg) scale(1.03)"), opacity: 1 }, MOVE],
      [14.3, { ...mark(-143.5, 0, 237, 550, [12, 12, 12, 12]), opacity: 1 }],
    ]);
    track($(".white"), [[13.2, { opacity: 0 }, "ease-in"], [13.75, { opacity: 1 }]]);

    // 5. The call. Its card becomes the steel tile.
    track($(".steel"), [
      [9.7, { ...box(call[0], call[1] + 0.8, call[2], call[3], u * 0.32), opacity: 0 }, OUT], [10.25, { ...box(...call, u * 0.32), opacity: 1 }],
      [13.2, { ...box(...call, u * 0.32), opacity: 1 }, MOVE], [14.3, { ...mark(135.5, 146, 253, 258, [10, 10, 112, 10]), opacity: 1 }],
    ]);
    track($(".metal"), [[13.3, { opacity: 0 }], [13.9, { opacity: 1 }]]);
    track($(".talk"), [[13.1, { opacity: 1 }], [13.35, { opacity: 0 }]]);
    show($(".who"), 10);
    $$(".says").forEach((el, i) => show(el, [10.4, 12.2][i], 0, u * 0.12));
    // The bars move while the bot speaks.
    $$(".voice i").forEach((el, i) => track(el, [
      [10.3, { transform: "scaleY(.2)" }],
      ...Array.from({ length: 11 }, (_, n) => [10.45 + n * 0.15, { transform: `scaleY(${0.35 + 0.65 * Math.abs(Math.sin(n * 1.9 + i * 1.3))})` }, "ease-in-out"]),
      [12.2, { transform: "scaleY(.2)" }],
    ]));

    // 6. The icon, the name and the button stay.
    track($(".plate"), [[13.8, { ...mark(0, 0, 780, 780, [180, 180, 180, 180]), opacity: 0 }, OUT], [14.5, { ...mark(0, 0, 823, 823, [190, 190, 190, 190]), opacity: 1 }]]);
    $$(".end > :not(.logo)").forEach((el, i) => show(el, 14.1 + i * 0.12, 0, 14));
    seek(time);
  }

  function seek(seconds) {
    time = Math.max(0, Math.min(LENGTH, seconds));
    animations.forEach((a) => { a.currentTime = time * 1000; });
    // 23:00 to 6:00 while the agents work.
    const minutes = Math.round((23 * 60 + Math.max(0, Math.min(1, (time - 5.2) / 3.7)) * 420) / 5) * 5 % 1440;
    $(".clock").textContent = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
    const over = time >= LENGTH;
    document.body.classList.toggle("playing", !over);
    $(".end").inert = !over;
    skip.textContent = over ? skip.dataset.again : skip.dataset.skip;
  }
  function tick(now) {
    seek((now - started) / 1000);
    if (time < LENGTH) frame = requestAnimationFrame(tick);
  }
  function play() {
    cancelAnimationFrame(frame);
    started = performance.now();
    frame = requestAnimationFrame(tick);
  }
  function stop(at) {
    cancelAnimationFrame(frame);
    seek(at);
  }

  skip.dataset.skip = skip.textContent;
  skip.hidden = false;
  document.documentElement.classList.add("moving");
  skip.addEventListener("click", () => (time < LENGTH ? stop(LENGTH) : play()));
  addEventListener("keydown", (e) => { if (e.key === "Escape" && time < LENGTH) stop(LENGTH); });
  addEventListener("resize", build);
  // The texts for the visitor's system come later and can move the icon.
  const texts = new ResizeObserver(build);
  $$(".end > :not(.logo)").forEach((el) => texts.observe(el));
  // A film in a tab behind others waits for its viewer.
  document.addEventListener("visibilitychange", () => {
    if (time >= LENGTH) return;
    if (document.hidden) cancelAnimationFrame(frame);
    else { started = performance.now() - time * 1000; frame = requestAnimationFrame(tick); }
  });
  window.film = { stop, play, length: LENGTH };

  build();
  const ready = Promise.all([document.fonts.ready, ...$$(".film img, .logo").map((i) => i.decode().catch(() => {}))]);
  Promise.race([ready, new Promise((done) => setTimeout(done, 2500))]).then(() => {
    build();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) stop(LENGTH);
    else if (!document.hidden) play();
  });
})();
