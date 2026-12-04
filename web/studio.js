const ui = Object.fromEntries([
  "replace-video", "drop-zone", "video-file", "empty-screen", "choose-video", "player",
  "file-name", "file-details", "presets", "source-mode", "source-summary", "factor-wrap",
  "factor", "estimate", "apply", "cancel-wrap", "render-monitor", "cancel", "status",
].map(id => [id, document.getElementById(id)]));

const sessionKey = "motion-studio-editor";
const state = {
  source: null,
  busy: "",
  job: null,
  estimateVersion: 0,
};

async function json(url, options) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "The local server could not complete the request.");
  }
  return data;
}

function duration(seconds) {
  return seconds < 60
    ? `${seconds.toFixed(1)} s`
    : `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

function styleKey() {
  return document.querySelector('input[name="style"]:checked').value;
}

function styleTitle() {
  return document.querySelector('input[name="style"]:checked').labels[0].querySelector("strong").textContent;
}

function slowFactor() {
  return ui["source-mode"].value === "slow" ? ui.factor.valueAsNumber : 1;
}

function validFactor() {
  const rate = slowFactor();
  return Number.isFinite(rate) && rate >= 1 && rate <= 30;
}

function describe(message = "", isError = false) {
  ui.status.textContent = message;
  ui.status.classList.toggle("is-error", isError);
}

function updateControls() {
  const busy = Boolean(state.busy);
  ui["choose-video"].disabled = busy;
  ui["replace-video"].disabled = busy;
  ui["replace-video"].hidden = !state.source;
  ui.presets.disabled = busy;
  ui["source-mode"].disabled = busy;
  ui.factor.disabled = busy;
  ui["factor-wrap"].hidden = ui["source-mode"].value !== "slow";
  ui["source-summary"].textContent = ui["source-mode"].selectedOptions[0].textContent;
  ui.apply.disabled = busy || !state.source || !validFactor();
  ui.apply.textContent = state.busy === "export" ? "Creating video…" : "Create video";
  ui["cancel-wrap"].hidden = state.busy !== "export";
  ui.cancel.disabled = !state.job;
  ui.player.inert = state.busy === "export";
}

function showSource() {
  const source = state.source;
  const player = ui.player;
  player.pause();
  ui["empty-screen"].hidden = Boolean(source);
  player.hidden = !source;
  if (source) {
    player.poster = source.poster || "";
    player.src = source.video;
    ui["file-name"].textContent = source.name;
    ui["file-details"].textContent = `${source.width} × ${source.height} · ${duration(source.duration)}`;
  } else {
    player.removeAttribute("src");
    player.removeAttribute("poster");
    player.load();
    ui["file-name"].textContent = "No video selected";
    ui["file-details"].textContent = "MP4, MOV, WebM and more";
  }
  updateControls();
}

function rememberSource() {
  try {
    sessionStorage.setItem(sessionKey, JSON.stringify({
      source: state.source,
      style: styleKey(),
      mode: ui["source-mode"].value,
      factor: ui.factor.value,
    }));
  } catch {
    // The editor continues to work in browsers that block session storage.
  }
}

async function restoreSource() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(sessionKey));
    if (!saved?.source || !/^[a-f0-9]{32}$/.test(saved.source.id)) return;
    const url = `/api/videos/${saved.source.id}/video`;
    const response = await fetch(url, { method: "HEAD", cache: "no-store" });
    if (!response.ok || state.source || state.busy) return;
    state.source = { ...saved.source, video: url };
    const option = Array.from(ui.presets.querySelectorAll("input")).find(input => input.value === saved.style);
    if (option) option.checked = true;
    ui["source-mode"].value = saved.mode === "slow" ? "slow" : "regular";
    ui.factor.value = saved.factor ?? "10";
    showSource();
    updateEstimate();
  } catch {
    // A previous upload can expire when the local server restarts.
  }
}

async function updateEstimate() {
  const version = ++state.estimateVersion;
  ui.estimate.textContent = "";
  updateControls();
  if (!state.source) return;
  rememberSource();
  if (!validFactor()) {
    ui.estimate.textContent = "Enter a factor from 1× to 30×";
    return;
  }
  const query = new URLSearchParams({
    video_id: state.source.id,
    style: styleKey(),
    base_rate: slowFactor(),
  });
  try {
    const data = await json(`/api/estimate?${query}`);
    if (version === state.estimateVersion) {
      ui.estimate.textContent = `Est. ${duration(data.duration)}`;
    }
  } catch {
    // The export endpoint also validates the source and settings.
  }
}

async function upload(file) {
  if (!file || state.busy) return;
  state.busy = "upload";
  describe(`Loading ${file.name}…`);
  updateControls();
  try {
    const form = new FormData();
    form.append("video", file);
    state.source = await json("/api/videos", { method: "POST", body: form });
    showSource();
    describe();
    updateEstimate();
  } catch (error) {
    describe(error.message, true);
  } finally {
    state.busy = "";
    updateControls();
  }
}

async function watch(job, style) {
  while (state.job === job) {
    const status = await json(`/api/exports/${job}`);
    setRenderMonitor(ui["render-monitor"], { ...status, style });
    if (status.state === "ready") {
      return true;
    }
    if (status.state === "cancelled") {
      describe("Export cancelled.");
      return false;
    }
    if (status.state === "failed") throw new Error(status.error || "The export failed.");
    await new Promise(resolve => setTimeout(resolve, 350));
  }
}

async function apply() {
  if (!state.source || state.busy || !validFactor()) return;
  const style = styleTitle();
  state.busy = "export";
  ui.player.pause();
  setRenderMonitor(ui["render-monitor"], { style, state: "queued", progress: 0 });
  describe();
  updateControls();
  let destination = "";
  try {
    const job = await json("/api/exports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        video_id: state.source.id,
        style: styleKey(),
        base_rate: slowFactor(),
      }),
    });
    state.job = job.id;
    updateControls();
    if (await watch(job.id, style)) destination = `/output?clip=${encodeURIComponent(job.id)}`;
  } catch (error) {
    describe(error.message, true);
  } finally {
    state.job = null;
    state.busy = "";
    ui.cancel.textContent = "Cancel";
    setRenderMonitor(ui["render-monitor"], null);
    updateControls();
  }
  if (destination) window.location.assign(destination);
}

ui["choose-video"].addEventListener("click", () => ui["video-file"].click());
ui["replace-video"].addEventListener("click", () => ui["video-file"].click());
ui["video-file"].addEventListener("change", () => {
  upload(ui["video-file"].files[0]);
  ui["video-file"].value = "";
});
ui["drop-zone"].addEventListener("dragover", event => {
  event.preventDefault();
  if (!state.busy) ui["drop-zone"].classList.add("is-dragging");
});
ui["drop-zone"].addEventListener("dragleave", event => {
  if (!ui["drop-zone"].contains(event.relatedTarget)) ui["drop-zone"].classList.remove("is-dragging");
});
ui["drop-zone"].addEventListener("drop", event => {
  event.preventDefault();
  ui["drop-zone"].classList.remove("is-dragging");
  upload(event.dataTransfer.files[0]);
});
ui.player.addEventListener("error", () => {
  if (state.source && state.busy !== "export" && ui.player.error) {
    describe("This source cannot be previewed in your browser. You can still export it to MP4.");
  }
});
ui.presets.addEventListener("change", updateEstimate);
ui["source-mode"].addEventListener("change", updateEstimate);
ui.factor.addEventListener("input", updateEstimate);
ui.apply.addEventListener("click", apply);
ui.cancel.addEventListener("click", async () => {
  if (!state.job) return;
  ui.cancel.disabled = true;
  ui.cancel.textContent = "Cancelling…";
  try {
    await json(`/api/exports/${state.job}/cancel`, { method: "POST" });
  } catch (error) {
    describe(error.message, true);
    ui.cancel.disabled = false;
    ui.cancel.textContent = "Cancel";
  }
});
updateControls();
restoreSource();
