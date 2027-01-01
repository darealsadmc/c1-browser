// Draws again when an element has another size, with the next picture. What is drawn can change sizes itself, which the
// browser reports as an error of the page if it happens inside of the observer: "ResizeObserver loop completed with
// undelivered notifications".
export function watchSize(node, draw) {
  let isAsked = false;
  const observer = new ResizeObserver(() => {
    if (isAsked) return;
    isAsked = true;
    requestAnimationFrame(() => {
      isAsked = false;
      draw();
    });
  });
  observer.observe(node);
  return observer;
}
