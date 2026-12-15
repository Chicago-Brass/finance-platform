// React 19 callback ref. Track the existing accessible selection, including
// keyboard navigation and history changes, without another selection state.
export function slidingSelection(group: HTMLElement | null) {
  if (!group) return;
  const update = () => {
    const item = group.querySelector<HTMLElement>(
      ':scope > :is([aria-current="page"], [aria-pressed="true"], [aria-selected="true"])'
    );
    if (!item || !item.offsetWidth) {
      group.removeAttribute("data-slider");
      return;
    }
    const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = item;
    group.style.setProperty("--slider-x", offsetLeft + "px");
    group.style.setProperty("--slider-y", offsetTop + "px");
    group.style.setProperty("--slider-width", offsetWidth + "px");
    group.style.setProperty("--slider-height", offsetHeight + "px");
    if (!group.hasAttribute("data-slider")) group.setAttribute("data-slider", "");
  };
  const resize = new ResizeObserver(update);
  const observeSizes = () => {
    resize.disconnect();
    resize.observe(group);
    Array.from(group.children).forEach(child => resize.observe(child));
    update();
  };
  const changes = new MutationObserver(records => {
    if (records.some(record => record.type === "childList")) observeSizes();
    else update();
  });
  changes.observe(group, {
    subtree: true, childList: true,
    attributeFilter: ["aria-current", "aria-pressed", "aria-selected"],
  });
  observeSizes();
  return () => {
    resize.disconnect();
    changes.disconnect();
  };
}
