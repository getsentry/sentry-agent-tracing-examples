// The ticket dialog is in the browser's top layer. Measure both it and the
// board in viewport coordinates so the same overlay can point into either.
const clamp = (value: number, max: number) =>
  Math.max(14, Math.min(max - 14, value));

const position = (guide: HTMLElement, target: HTMLElement, reveal: boolean) => {
  const bubble = guide.querySelector<HTMLElement>(".tour-bubble");
  if (!bubble) {
    return;
  }
  const { offsetWidth: width, offsetHeight: height } = bubble;
  const area = target.getBoundingClientRect();
  const beside =
    area.left >= width + 48 || innerWidth - area.right >= width + 48;
  if (reveal) {
    const top = target.closest("dialog") ? 78 : 18;
    const bottom = innerHeight - (beside ? 18 : height + 38);
    const offset =
      area.top < top
        ? area.top - top - 48
        : Math.min(area.top - top, Math.max(0, area.bottom - bottom));
    if (area.top < top || offset > 0) {
      (target.closest("dialog") ?? window).scrollBy(0, offset);
    }
  }
  const box = target.getBoundingClientRect();
  const center = box.top + box.height / 2;
  const middle = box.left + box.width / 2;
  const place = (name: string, value: number) => {
    guide.style.setProperty(`--${name}`, `${value}px`);
  };
  place("x", box.left - 5);
  place("y", box.top - 5);
  place("w", box.width + 10);
  place("h", box.height + 10);
  if (beside) {
    const left = box.left >= width + 48;
    const y = clamp(center - height / 2, innerHeight - height);
    guide.dataset.side = left ? "left" : "right";
    place("top", y);
    place("left", left ? box.left - width - 28 : box.right + 28);
    place("arrow", clamp(center - y, height));
  } else {
    const x = clamp(middle - width / 2, innerWidth - width);
    const above =
      box.bottom + height + 36 > innerHeight && box.top > height + 36;
    guide.dataset.side = above ? "above" : "below";
    place(
      "top",
      clamp(
        above ? box.top - height - 22 : box.bottom + 22,
        innerHeight - height
      )
    );
    place("left", x);
    place("arrow", clamp(middle - x, width));
  }
};

export const attachGuide = (root: HTMLElement) => {
  let previous: string | undefined;
  const align = () => {
    const guide = root.querySelector<HTMLElement>(".tour-overlay");
    const target = guide?.dataset.target;
    const changed = target !== previous;
    previous = target;
    if (guide && target === "") {
      delete guide.dataset.side;
    } else if (guide && target !== undefined) {
      const item = [...root.querySelectorAll<HTMLElement>(target)].find(
        (element) => element.offsetWidth > 0
      );
      if (item) {
        position(guide, item, changed);
      }
    }
  };
  new MutationObserver(align).observe(root, {
    subtree: true,
    childList: true,
    attributeFilter: ["data-target", "open"],
  });
  window.addEventListener("resize", align);
  document.addEventListener("scroll", align, true);
};
