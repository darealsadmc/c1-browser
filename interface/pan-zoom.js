// A drawing that is moved by dragging and comes nearer with the wheel. `world` is what moves in `picture`, view is
// { x, y, zoom } and stays that of the caller.

/** chose(target): a press without a drag. moved(): after every change. Gives place(), which shows the view. */
export function panZoom(picture, world, view, { chose, moved = () => {}, least = 0.1, most = 3 }) {
  const place = () => {
    world.setAttribute('transform', `scale(${view.zoom}) translate(${-view.x} ${-view.y})`);
    moved();
  };
  picture.onwheel = (e) => {
    e.preventDefault();
    const { left, top } = picture.getBoundingClientRect();
    const [x, y] = [e.clientX - left, e.clientY - top];
    const zoom = Math.max(least, Math.min(most, view.zoom * Math.exp(-e.deltaY / 500)));
    // What is under the pointer stays there.
    view.x += x / view.zoom - x / zoom;
    view.y += y / view.zoom - y / zoom;
    view.zoom = zoom;
    place();
  };
  picture.onpointerdown = (e) => {
    const from = { x: e.clientX, y: e.clientY, view: { ...view } };
    let isDrag = false;
    picture.onpointermove = (m) => {
      if (!isDrag && Math.hypot(m.clientX - from.x, m.clientY - from.y) < 4) return;
      if (!isDrag) picture.setPointerCapture(e.pointerId);
      isDrag = true;
      view.x = from.view.x - (m.clientX - from.x) / view.zoom;
      view.y = from.view.y - (m.clientY - from.y) / view.zoom;
      place();
    };
    picture.onpointerup = () => {
      picture.onpointermove = picture.onpointerup = null;
      if (!isDrag) chose(e.target);
    };
  };
  return place;
}
