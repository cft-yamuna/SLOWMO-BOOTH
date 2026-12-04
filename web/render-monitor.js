function setRenderMonitor(root, render) {
  root.hidden = !render;
  if (!render) return;

  const ratio = Number(render.progress);
  const percent = Number.isFinite(ratio) && ratio > 0 ? Math.min(100, Math.floor(ratio * 100)) : null;
  const title = render.state === "ready" ? "Video ready"
    : percent !== null && percent >= 95 ? "Finishing video" : "Creating video";
  const heading = root.querySelector("[data-render-title]");
  if (heading.textContent !== title) heading.textContent = title;
  root.querySelector("[data-render-style]").textContent = render.style;
  root.querySelector("[data-render-percent]").textContent = percent === null ? "" : `${percent}%`;

  const meter = root.querySelector(".render-meter");
  meter.classList.toggle("is-indeterminate", percent === null);
  meter.style.setProperty("--render-progress", `${percent ?? 0}%`);
  if (percent === null) meter.removeAttribute("aria-valuenow");
  else meter.setAttribute("aria-valuenow", String(percent));
}
