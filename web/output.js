const player = document.getElementById("output-player");
const empty = document.getElementById("output-empty");
const screen = document.querySelector(".output-main");
const style = document.getElementById("output-style");
const status = document.getElementById("display-status");
const download = document.getElementById("output-download");
const fullscreen = document.getElementById("fullscreen");
const monitor = document.getElementById("render-monitor");
const requested = new URLSearchParams(window.location.search).get("clip");
const feed = requested ? `/api/output?clip=${encodeURIComponent(requested)}` : "/api/output";
let current = null;
let rendering = false;

function playCurrent() {
  const selected = current;
  player.play().catch(error => {
    if (current === selected && !rendering && error.name !== "AbortError") {
      status.textContent = "Press play to watch the clip.";
    }
  });
}

function show(output) {
  current = output?.id ?? null;
  player.hidden = !output;
  empty.hidden = Boolean(output);
  download.hidden = !output;
  style.textContent = output?.style ?? "Output screen";
  if (!output) {
    player.pause();
    player.removeAttribute("src");
    player.load();
    download.removeAttribute("href");
    return;
  }
  download.href = output.download;
  download.download = output.name;
  player.muted = true;
  player.src = output.video;
  playCurrent();
}

async function refresh() {
  try {
    const response = await fetch(feed, { cache: "no-store" });
    if (!response.ok) throw new Error("Could not reach the output feed.");
    const { output, render } = await response.json();
    if (status.textContent === "Reconnecting to Motion Studio…") status.textContent = "";
    const wasRendering = rendering;
    rendering = Boolean(render);
    setRenderMonitor(monitor, render);
    if (rendering) {
      if (!wasRendering) player.pause();
      player.hidden = true;
      empty.hidden = true;
      download.hidden = true;
      style.textContent = render.style;
    } else if ((output?.id ?? null) !== current) {
      status.textContent = "";
      show(output);
    } else if (wasRendering) {
      player.hidden = !output;
      empty.hidden = Boolean(output);
      download.hidden = !output;
      style.textContent = output?.style ?? "Output screen";
      if (output) playCurrent();
    }
  } catch {
    status.textContent = "Reconnecting to Motion Studio…";
  }
  window.setTimeout(refresh, 950);
}

fullscreen.hidden = !document.fullscreenEnabled;
fullscreen.addEventListener("click", async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await screen.requestFullscreen();
  } catch {
    status.textContent = "Fullscreen is unavailable in this browser.";
  }
});
document.addEventListener("fullscreenchange", () => {
  fullscreen.textContent = document.fullscreenElement ? "Exit fullscreen" : "Fullscreen";
});
player.addEventListener("playing", () => {
  if (status.textContent === "Press play to watch the clip.") status.textContent = "";
});
refresh();
