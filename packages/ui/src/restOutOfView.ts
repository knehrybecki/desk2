let watch: IntersectionObserver | null = null;

/**
 * Ref of an element with an endless animation, in a list that may be long. The web view moves what it shows on the
 * graphics card for free, but what is scrolled away it counts on the main thread in every frame. So out of view the
 * animation stands (`data-out-of-view` in index.css) and goes on when the element comes back.
 */
export function restOutOfView(el: HTMLElement | null): (() => void) | undefined {
  if (!el || typeof IntersectionObserver === "undefined") return undefined;
  watch ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) target.toggleAttribute("data-out-of-view", !isIntersecting);
  });
  watch.observe(el);
  return () => watch?.unobserve(el);
}
