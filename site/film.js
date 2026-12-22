// A short film that ends as the page itself: its three shapes become Desk's icon above the download button.
// Every shape has one animation over the whole film, so any moment can be shown (seek) and resizing keeps the time.
(() => {
  // When the scenes begin, in seconds. The tour shows one feature per beat.
  const ASK = 1.5, NIGHT = 3.5, DESK = 6.5, TOUR = 9.8, BEAT = 1.8, END = TOUR + 9 * BEAT, LENGTH = END + 1.9;
  // Real seconds for one second of the film: how fast the whole of it is watched.
  const PACE = 1.25;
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
    [from, { opacity: 0, transform: `translateY(${dy}px)` }, OUT], [from + 0.4, { opacity: 1, transform: "none" }],
    ...(to ? [[to, { opacity: 1, transform: "none" }], [to + 0.25, { opacity: 0, transform: `translateY(${-dy / 2}px)` }]] : []),
  ]);
  const swap = (el, from, to) => track(el, [[from, { opacity: 0 }], [from + 0.18, { opacity: 1 }], [to - 0.12, { opacity: 1 }], [to, { opacity: 0 }]]);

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
    const orb = (x, y, s) => box(x, y, s, s, [s * u, s * u, s * u, s * u]);

    // The tour. m: its unit (--v in the styles); every place below is in it, from the middle of the window or the phone.
    const m = tall ? 1 : 1.2;
    const beside = tall ? [0, -1.9] : [-2.1, 0.8], alone = tall ? [0, 0] : [0, 0.7], phone = tall ? [0, 3.5] : [5, 0.8];
    const at = (i) => TOUR + i * BEAT;
    /** The window of each feature: its middle, size and corners. The desktop stays for two of them. */
    const shots = [
      [beside, 8.2, 4.6, 0.22], [beside, 8.2, 4.6, 0.22], [beside, 7.8, 2.4, 0.3], [alone, 8, 3.7, 0.3], [alone, 7.8, 4.9, 0.3],
      [alone, 8.2, 5, 0.22], [alone, 8.2, 1.7, 0.45], [alone, 8.2, 3, 0.3], [alone, 6.4, 1.25, 0.62],
    ];
    const dot = (from, x, y, s = 0.42) => orb(from[0] + x * m, from[1] + y * m, s * m);
    /** The same light is the pointer, the finger, one of the bots and the voice of the bar. */
    const light = [
      [[0.3, dot(beside, -2.6, -1.1)], [0.62, dot(beside, 2.95, 1.45)], [0.7, dot(beside, 2.95, 1.45, 0.3)], [0.78, dot(beside, 2.95, 1.45)]],
      [[0.3, dot(beside, 2.95, 1.45)], [0.72, dot(beside, -1.2, -0.7)]],
      [[0.36, dot(phone, 1.25, 0.6)], [0.44, dot(phone, 1.25, 0.6, 0.3)], [0.52, dot(phone, 1.25, 0.6)]],
      [[0.3, dot(alone, 3.3, -0.35)], [0.45, dot(alone, -3.3, 1.06)], [0.75, dot(alone, -0.35, 1.06)]],
      [[0.25, dot(alone, -2.85, 0, 0.9)], [0.5, dot(alone, -2.85, 0, 1)], [0.7, dot(alone, -2.85, 0, 0.9)]],
      [[0.25, dot(alone, 0.6, -1)], [0.55, dot(alone, 3.55, 1.2)], [0.63, dot(alone, 3.55, 1.2, 0.3)], [0.71, dot(alone, 3.55, 1.2)]],
      [[0.25, dot(alone, 3.45, 0, 0.7)], [0.6, dot(alone, 3.45, 0, 0.7)], [0.7, dot(alone, 3.45, 0, 0.84)], [0.8, dot(alone, 3.45, 0, 0.7)]],
      [[0.25, dot(alone, -2.55, -0.88)], [0.5, dot(alone, 0, -0.88)], [0.75, dot(alone, 2.55, -0.88)]],
      [[0.25, dot(alone, -2.5, 0, 0.8)], [0.5, dot(alone, -2.5, 0, 0.94)], [0.75, dot(alone, -2.5, 0, 0.8)]],
    ].flatMap((steps, i) => steps.map(([t, style]) => [at(i) + t * BEAT, style, MOVE]));

    // 1. "Hej Desk": a voice wakes up. 2. The words of the task: the voice moves with each of them.
    const top = tall ? -3 : -1.7;
    const place = tall ? [[0, -3.9], [0, 0], [0, 3.9]] : [[-5, 0.2], [0, 0.2], [5, 0.2]];
    const edge = tall ? 1.4 : 1.2;
    const asked = $$(".ask span"), word = Math.min(0.17, 1.3 / asked.length);
    const talk = asked.flatMap((_, i) => [[ASK + 0.1 + i * word, orb(0, top, 1.75), "ease-out"], [ASK + 0.16 + i * word, orb(0, top, 2.05), "ease-in"]]);
    const call = tall ? [0, 4, 8, 5.5] : [4, 1.45, 6.8, 5];
    const face = [call[0] - call[2] / 2 + 0.95, call[1] - call[3] / 2 + 0.9];
    // 3. The night: the light carries the work from one agent to the next. 4. It is the voice that calls.
    const agent = (i) => orb(place[i][0], place[i][1] - edge, 0.42);
    track($(".petal"), [
      [0.1, orb(0, top, 0.01), OUT], [0.65, orb(0, top, 1.9), "ease-in-out"], [1, orb(0, top, 2.15), "ease-in-out"], [1.4, orb(0, top, 1.75), "ease-in-out"],
      ...talk,
      [NIGHT - 0.15, orb(0, top, 1.75), MOVE],
      [NIGHT + 0.3, agent(0)], [NIGHT + 0.75, agent(0), MOVE], [NIGHT + 1.2, agent(1)], [NIGHT + 1.7, agent(1), MOVE], [NIGHT + 2.15, agent(2)], [DESK + 0.1, agent(2), MOVE],
      ...[0.9, 1.05, 0.9, 1.05, 0.9, 0.9].map((s, i) => [DESK + 0.85 + i * 0.45, orb(...face, s), i > 4 ? MOVE : "ease-in-out"]),
      ...light,
      [END - 0.08, dot(alone, -2.5, 0, 0.8), MOVE], [END + 0.85, mark(135.5, -146, 253, 258, [10, 112, 10, 10])],
    ]);
    track($(".eye"), [[0.45, { transform: "translate(-50%,-50%) scale(0)" }, OUT], [0.9, { transform: "translate(-50%,-50%) scale(1)" }]]);
    $$(".hello span").forEach((el, i) => show(el, 0.45 + i * 0.25, ASK - 0.15, u * 0.25));
    asked.forEach((el, i) => show(el, ASK + 0.1 + i * word, NIGHT - 0.25, u * 0.18));

    show($(".clock"), NIGHT, DESK - 0.1);
    place.forEach(([x, y], i) => {
      const el = $(`.s${i + 1}`), from = NIGHT + i * 0.95, size = tall ? [6.4, 2.3] : [3.9, 2];
      track(el, [
        [from, { ...box(x, y, ...size, u * 0.28, "scale(.86)"), opacity: 0 }, OUT], [from + 0.4, { ...box(x, y, ...size, u * 0.28), opacity: 1 }],
        [DESK - 0.05, { ...box(x, y, ...size, u * 0.28), opacity: 1 }, "ease-in"], [DESK + 0.25, { ...box(x, y, ...size, u * 0.28, "scale(.94)"), opacity: 0 }],
      ]);
      track(el.querySelector(".doing"), [[from + 0.6, { opacity: 1 }], [from + 0.72, { opacity: 0 }]]);
      track(el.querySelector(".done"), [[from + 0.7, { opacity: 0 }], [from + 0.85, { opacity: 1 }]]);
    });
    [[0, 1], [1, 2]].forEach(([a, b], i) => {
      const [p, q] = [place[a], place[b]], half = tall ? 1.15 : 1.95, from = NIGHT + 0.75 + i * 0.95;
      const where = tall ? box(0, (p[1] + q[1]) / 2, 0.05, q[1] - p[1] - 2 * half, 0) : box((p[0] + q[0]) / 2, p[1], q[0] - p[0] - 2 * half, 0.05, 0);
      const wire = (scale, opacity) => ({ ...where, transform: `${where.transform} ${scale}`, opacity });
      track($(`.w${i + 1}`), [[from, wire(tall ? "scaleY(0)" : "scaleX(0)", 1), MOVE], [from + 0.45, wire("scale(1)", 1)], [DESK - 0.05, wire("scale(1)", 1)], [DESK + 0.15, wire("scale(1)", 0)]]);
    });

    // Desk itself. Its window shows every feature of the tour and becomes the white slab of the icon.
    const win = tall ? [0, -2.4, 8.4, 5.25] : [-0.9, -0.35, 11.6, 7.25], flat = "perspective(1400px) rotateX(0deg) scale(1)";
    const shot = ([from, sw, sh, r]) => ({ ...box(from[0], from[1], sw * m, sh * m, r * m * u, flat), opacity: 1 });
    track($(".slab"), [
      [DESK, { ...box(win[0], win[1] + 1.6, win[2], win[3], u * 0.2, "perspective(1400px) rotateX(24deg) scale(.82)"), opacity: 0 }, OUT],
      [DESK + 0.8, { ...box(...win, u * 0.2, flat), opacity: 1 }], [TOUR - 0.12, { ...box(...win, u * 0.2, flat), opacity: 1 }, MOVE],
      ...shots.flatMap((s, i) => [[at(i) + 0.2, shot(s)], [at(i + 1) - 0.12, shot(s), MOVE]]),
      [END + 0.85, { ...mark(-143.5, 0, 237, 550, [12, 12, 12, 12]), opacity: 1 }],
    ]);
    track($(".slab img"), [[TOUR - 0.12, { opacity: 1 }], [TOUR + 0.05, { opacity: 0 }]]);
    track($(".white"), [[END, { opacity: 0 }, "ease-in"], [END + 0.45, { opacity: 1 }]]);
    const size = (el, sw, sh) => Object.assign(el.style, { width: `${sw * m * u}px`, height: `${sh * m * u}px` });
    $$(".slab .view").forEach((el, i) => {
      const n = i && i + 1, [, sw, sh] = shots[n];
      size(el, sw, sh);
      swap(el, at(n), at(i ? n + 1 : 2));
    });
    $$(".cap").forEach((el, i) => swap(el, at(i) - 0.03, at(i + 1) - 0.03));

    // The call. Its card becomes the camera, then the phone, and at the end the steel tile.
    const camera = { ...box(...phone, 3.1 * m, 3.4 * m, u * 0.32), opacity: 1 }, handset = { ...box(...phone, 3.1 * m, 5.2 * m, u * 0.5 * m), opacity: 1 };
    const tile = mark(135.5, 146, 253, 258, [10, 10, 112, 10]);
    track($(".steel"), [
      [DESK + 0.6, { ...box(call[0], call[1] + 0.8, call[2], call[3], u * 0.32), opacity: 0 }, OUT], [DESK + 1.05, { ...box(...call, u * 0.32), opacity: 1 }],
      [TOUR - 0.12, { ...box(...call, u * 0.32), opacity: 1 }, MOVE], [at(0) + 0.2, camera], [at(1) - 0.12, camera, MOVE], [at(1) + 0.2, handset],
      [at(3) - 0.12, handset, MOVE], [at(3) + 0.12, { ...box(phone[0] + (tall ? 0 : 2), phone[1] + (tall ? 3 : 0), 3.1 * m, 5.2 * m, u * 0.5 * m), opacity: 0 }],
      [END - 0.1, { ...tile, opacity: 0 }], [END + 0.4, { ...tile, opacity: 0 }, OUT], [END + 0.85, { ...tile, opacity: 1 }],
    ]);
    track($(".metal"), [[END - 0.1, { opacity: 0 }], [END, { opacity: 1 }]]);
    $$(".steel .view").forEach((el, i) => {
      size(el, 3.1, i ? 5.2 : 3.4);
      swap(el, at(i), at(i + 1));
    });
    track($(".talk"), [[TOUR - 0.2, { opacity: 1 }], [TOUR - 0.02, { opacity: 0 }]]);
    show($(".who"), DESK + 0.85);
    $$(".talk .says").forEach((el, i) => show(el, DESK + [1.1, 2.45][i], 0, u * 0.12));
    // The bars move while the bot speaks.
    $$(".voice i").forEach((el, i) => track(el, [
      [DESK + 1, { transform: "scaleY(.2)" }],
      ...Array.from({ length: 9 }, (_, n) => [DESK + 1.12 + n * 0.14, { transform: `scaleY(${0.35 + 0.65 * Math.abs(Math.sin(n * 1.9 + i * 1.3))})` }, "ease-in-out"]),
      [DESK + 2.45, { transform: "scaleY(.2)" }],
    ]));

    // What happens inside the features.
    const v = m * u, move = (x, y, turn = 0) => ({ transform: `translate(${x * v}px,${y * v}px) rotate(${turn}deg)` });
    track($(".camera svg"), [[at(0) + 0.3 * BEAT, move(-0.3, 0.1, -14), MOVE], [at(0) + 0.62 * BEAT, move(0.3, 0.15, 14)]]);
    track($(".finger"), [[at(1) + 0.3 * BEAT, move(0.1, 0.2), MOVE], [at(1) + 0.72 * BEAT, move(-0.9, -0.5)]]);
    track($(".yes"), [[at(2) + 0.42 * BEAT, { backgroundColor: "#232B39", color: "#F4F5F7" }], [at(2) + 0.5 * BEAT, { backgroundColor: "#34D399", color: "#0D1117" }]]);
    track($(".before"), [[at(2) + 0.5 * BEAT, { opacity: 1 }], [at(2) + 0.6 * BEAT, { opacity: 0 }]]);
    track($(".after"), [[at(2) + 0.55 * BEAT, { opacity: 0 }], [at(2) + 0.65 * BEAT, { opacity: 1 }]]);
    track($(".part"), [[at(3) + 0.45 * BEAT, { transform: "scaleX(0)" }, MOVE], [at(3) + 0.75 * BEAT, { transform: "scaleX(.45)" }]]);
    $$(".team p").forEach((el, i) => track(el, [[at(4) + i * 0.17, { opacity: i ? 0 : 1 }], [at(4) + 0.12 + i * 0.17, { opacity: 1 }]]));
    track($(".word s"), [[at(6) + 0.45 * BEAT, { opacity: 1 }], [at(6) + 0.52 * BEAT, { opacity: 0 }]]);
    track($(".word b"), [[at(6) + 0.48 * BEAT, { opacity: 0 }], [at(6) + 0.56 * BEAT, { opacity: 1 }]]);
    $$(".tools span").forEach((el, i) => track(el, [[at(7) + (0.2 + i * 0.25) * BEAT, { opacity: 0 }], [at(7) + (0.3 + i * 0.25) * BEAT, { opacity: 1 }]]));

    // The icon, the name and the button stay.
    track($(".plate"), [[END + 0.4, { ...mark(0, 0, 780, 780, [180, 180, 180, 180]), opacity: 0 }, OUT], [END + 1.05, { ...mark(0, 0, 823, 823, [190, 190, 190, 190]), opacity: 1 }]]);
    $$(".end > :not(.logo)").forEach((el, i) => show(el, END + 0.7 + i * 0.12, 0, 14));
    seek(time);
  }

  function seek(seconds) {
    time = Math.max(0, Math.min(LENGTH, seconds));
    animations.forEach((a) => { a.currentTime = time * 1000; });
    // 23:00 to 6:00 while the agents work.
    const minutes = Math.round((23 * 60 + Math.max(0, Math.min(1, (time - NIGHT - 0.1) / 2.7)) * 420) / 5) * 5 % 1440;
    $(".clock").textContent = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
    const over = time >= LENGTH;
    document.body.classList.toggle("playing", !over);
    $(".end").inert = !over;
    skip.textContent = over ? skip.dataset.again : skip.dataset.skip;
  }
  function tick(now) {
    seek((now - started) / 1000 / PACE);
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
    else { started = performance.now() - time * PACE * 1000; frame = requestAnimationFrame(tick); }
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
