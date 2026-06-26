// Darkroom — fully client-side HEIC/HEVC converter.
// No file data ever leaves the page. Images: heic-to (current libheif, WASM).
// Video: ffmpeg.wasm (loaded lazily on first video job).

const $ = (sel) => document.querySelector(sel);

const els = {
  drop: $("#drop"),
  picker: $("#picker"),
  queue: $("#queue"),
  queueActions: $("#queueActions"),
  saveAll: $("#saveAllBtn"),
  clear: $("#clearBtn"),
  imgTarget: $("#imgTarget"),
  vidTarget: $("#vidTarget"),
  jpgField: $("#jpgQualityField"),
  jpgQuality: $("#jpgQuality"),
  jpgOut: $("#jpgQualityOut"),
  status: $("#status"),
  statusLabel: $("#statusLabel"),
  repoLink: $("#repoLink"),
};

const IMAGE_EXT = new Set(["heic", "heif", "hif"]);
const VIDEO_EXT = new Set(["hevc", "h265", "265", "mov", "mp4", "m4v", "qt"]);

const items = [];
let idSeq = 0;
let pumping = false;

/* ---------- status badge ---------- */
function refreshStatus() {
  if (window.crossOriginIsolated) {
    els.statusLabel.textContent = "on-device · isolated";
    els.status.classList.remove("is-warn");
  } else {
    els.statusLabel.textContent = "on-device";
  }
}
function setBusy(b) {
  els.status.classList.toggle("is-busy", b);
}

/* ---------- repo link (best effort) ---------- */
(function deriveRepoLink() {
  const h = location.hostname;
  if (h.endsWith(".github.io")) {
    const user = h.replace(".github.io", "");
    const seg = location.pathname.split("/").filter(Boolean)[0];
    els.repoLink.href = seg
      ? `https://github.com/${user}/${seg}`
      : `https://github.com/${user}`;
  } else {
    els.repoLink.hidden = true;
  }
})();

/* ---------- helpers ---------- */
function extOf(name) {
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : name.slice(i + 1).toLowerCase();
}
function baseOf(name) {
  const i = name.lastIndexOf(".");
  return i < 0 ? name : name.slice(0, i);
}
function classify(file) {
  const e = extOf(file.name);
  if (IMAGE_EXT.has(e)) return "image";
  if (VIDEO_EXT.has(e)) return "video";
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  return "video"; // default: let ffmpeg try
}

/* ---------- queue UI ---------- */
function addFiles(fileList) {
  for (const file of fileList) {
    const kind = classify(file);
    const item = {
      id: ++idSeq,
      file,
      kind,
      status: "queued",
      outName: null,
      outUrl: null,
      el: null,
      bar: null,
      meta: null,
      action: null,
    };
    renderItem(item);
    items.push(item);
  }
  els.queueActions.hidden = items.length === 0;
  pump();
}

function renderItem(item) {
  const el = document.createElement("div");
  el.className = "item";
  el.innerHTML = `
    <div class="item__main">
      <div class="item__name"></div>
      <div class="item__meta"></div>
    </div>
    <div class="item__action"></div>
    <div class="item__bar"><span></span></div>
  `;
  el.querySelector(".item__name").textContent = item.file.name;
  item.el = el;
  item.bar = el.querySelector(".item__bar > span");
  item.meta = el.querySelector(".item__meta");
  item.action = el.querySelector(".item__action");
  setMeta(item, "queued");
  els.queue.appendChild(el);
}

function targetLabel(item) {
  if (item.kind === "image") {
    return els.imgTarget.value === "image/png" ? "PNG" : "JPEG";
  }
  return {
    prores_hq: "ProRes 422 HQ",
    prores_4444: "ProRes 4444",
    dnxhr_hq: "DNxHR HQ",
    h264: "H.264 MP4",
  }[els.vidTarget.value];
}

function setMeta(item, state, extra) {
  const src = extOf(item.file.name).toUpperCase() || (item.kind === "image" ? "IMG" : "VID");
  const dst = targetLabel(item);
  let tail = "";
  if (state === "queued") tail = "queued";
  else if (state === "running") tail = extra || "working…";
  else if (state === "done") tail = "done";
  else if (state === "error") tail = `<span class="err">${extra || "failed"}</span>`;
  item.meta.innerHTML = `${src} <span class="arrow">→</span> ${dst} · ${tail}`;
}

function setProgress(item, frac) {
  item.bar.style.width = `${Math.max(0, Math.min(1, frac)) * 100}%`;
}

function markDone(item, blob, outName) {
  item.status = "done";
  item.outName = outName;
  item.outUrl = URL.createObjectURL(blob);
  item.el.classList.add("is-done");
  setProgress(item, 1);
  setMeta(item, "done");
  const a = document.createElement("a");
  a.className = "btn btn--sm";
  a.textContent = "Save";
  a.href = item.outUrl;
  a.download = outName;
  item.action.replaceChildren(a);
}

function markError(item, msg) {
  item.status = "error";
  item.el.classList.add("is-error");
  setProgress(item, 1);
  setMeta(item, "error", msg);
}

/* ---------- image pipeline (heic-to) ---------- */
async function convertImage(item) {
  const toType = els.imgTarget.value;
  const quality = toType === "image/jpeg" ? parseFloat(els.jpgQuality.value) : undefined;
  // heic-to returns a single Blob (the primary image); keep the array guard defensive.
  const out = await HeicTo({ blob: item.file, type: toType, quality });
  const blobs = Array.isArray(out) ? out : [out];
  const ext = toType === "image/png" ? "png" : "jpg";

  if (blobs.length === 1) {
    markDone(item, blobs[0], `${baseOf(item.file.name)}.${ext}`);
    return;
  }
  // Multi-image HEIC (e.g. burst): present each.
  markDone(item, blobs[0], `${baseOf(item.file.name)}-1.${ext}`);
  for (let i = 1; i < blobs.length; i++) {
    const sub = {
      id: ++idSeq, file: item.file, kind: "image", status: "done",
      el: null, bar: null, meta: null, action: null,
    };
    renderItem(sub);
    items.push(sub);
    markDone(sub, blobs[i], `${baseOf(item.file.name)}-${i + 1}.${ext}`);
  }
}

/* ---------- video pipeline (ffmpeg.wasm, lazy) ---------- */
let ffmpeg = null;
let ffmpegLoading = null;
let activeVideoItem = null;

async function loadFFmpeg() {
  if (ffmpeg) return ffmpeg;
  if (ffmpegLoading) return ffmpegLoading;

  if (!window.crossOriginIsolated) {
    els.status.classList.add("is-warn");
    throw new Error("video needs cross-origin isolation — reload the page once");
  }

  ffmpegLoading = (async () => {
    const { FFmpeg } = await import("@ffmpeg/ffmpeg");
    const { toBlobURL } = await import("@ffmpeg/util");
    const base = "https://cdn.jsdelivr.net/npm/@ffmpeg/core-mt@0.12.6/dist/esm";
    const inst = new FFmpeg();
    inst.on("progress", ({ progress }) => {
      if (activeVideoItem) setProgress(activeVideoItem, progress);
    });
    await inst.load({
      coreURL: await toBlobURL(`${base}/ffmpeg-core.js`, "text/javascript"),
      wasmURL: await toBlobURL(`${base}/ffmpeg-core.wasm`, "application/wasm"),
      workerURL: await toBlobURL(`${base}/ffmpeg-core.worker.js`, "text/javascript"),
    });
    ffmpeg = inst;
    return inst;
  })();
  return ffmpegLoading;
}

function videoArgs(target, inName, outName) {
  switch (target) {
    case "prores_4444":
      return ["-i", inName, "-c:v", "prores_ks", "-profile:v", "4",
              "-pix_fmt", "yuva444p10le", "-c:a", "pcm_s16le", outName];
    case "dnxhr_hq":
      return ["-i", inName, "-c:v", "dnxhd", "-profile:v", "dnxhr_hq",
              "-pix_fmt", "yuv422p", "-c:a", "pcm_s16le", outName];
    case "h264":
      return ["-i", inName, "-c:v", "libx264", "-crf", "18", "-preset", "medium",
              "-pix_fmt", "yuv420p", "-c:a", "aac", outName];
    case "prores_hq":
    default:
      return ["-i", inName, "-c:v", "prores_ks", "-profile:v", "3", "-vendor", "apl0",
              "-pix_fmt", "yuv422p10le", "-c:a", "pcm_s16le", outName];
  }
}

async function convertVideo(item) {
  const { fetchFile } = await import("@ffmpeg/util");
  const ff = await loadFFmpeg();

  const target = els.vidTarget.value;
  const inName = "in." + (extOf(item.file.name) || "mov");
  const isMp4 = target === "h264";
  const outName = "out." + (isMp4 ? "mp4" : "mov");

  activeVideoItem = item;
  setMeta(item, "running", "transcoding…");
  await ff.writeFile(inName, await fetchFile(item.file));
  const code = await ff.exec(videoArgs(target, inName, outName));
  if (code !== 0) {
    await safeDelete(ff, inName);
    throw new Error("ffmpeg exited " + code);
  }
  const data = await ff.readFile(outName);
  const mime = isMp4 ? "video/mp4" : "video/quicktime";
  const blob = new Blob([data.buffer], { type: mime });
  await safeDelete(ff, inName);
  await safeDelete(ff, outName);
  activeVideoItem = null;
  markDone(item, blob, `${baseOf(item.file.name)}.${isMp4 ? "mp4" : "mov"}`);
}

async function safeDelete(ff, name) {
  try { await ff.deleteFile(name); } catch (_) { /* ignore */ }
}

/* ---------- sequential pump (predictable memory use) ---------- */
async function pump() {
  if (pumping) return;
  pumping = true;
  setBusy(true);
  try {
    for (const item of items) {
      if (item.status !== "queued") continue;
      item.status = "running";
      setMeta(item, "running");
      setProgress(item, item.kind === "image" ? 0.4 : 0.02);
      try {
        if (item.kind === "image") await convertImage(item);
        else await convertVideo(item);
      } catch (err) {
        console.error(err);
        markError(item, (err && err.message) ? err.message : "failed");
        activeVideoItem = null;
      }
    }
  } finally {
    pumping = false;
    setBusy(false);
    refreshStatus();
  }
}

/* ---------- events ---------- */
els.drop.addEventListener("click", () => els.picker.click());
els.drop.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); els.picker.click(); }
});
els.picker.addEventListener("change", () => {
  if (els.picker.files.length) addFiles(els.picker.files);
  els.picker.value = "";
});

["dragenter", "dragover"].forEach((ev) =>
  els.drop.addEventListener(ev, (e) => {
    e.preventDefault();
    els.drop.classList.add("is-over");
  })
);
["dragleave", "drop"].forEach((ev) =>
  els.drop.addEventListener(ev, (e) => {
    e.preventDefault();
    els.drop.classList.remove("is-over");
  })
);
els.drop.addEventListener("drop", (e) => {
  const f = e.dataTransfer && e.dataTransfer.files;
  if (f && f.length) addFiles(f);
});

els.imgTarget.addEventListener("change", () => {
  els.jpgField.hidden = els.imgTarget.value !== "image/jpeg";
  // refresh queued image metas
  items.filter((i) => i.kind === "image" && i.status === "queued")
       .forEach((i) => setMeta(i, "queued"));
});
els.vidTarget.addEventListener("change", () => {
  items.filter((i) => i.kind === "video" && i.status === "queued")
       .forEach((i) => setMeta(i, "queued"));
});
els.jpgQuality.addEventListener("input", () => {
  els.jpgOut.textContent = parseFloat(els.jpgQuality.value).toFixed(2);
});

els.saveAll.addEventListener("click", () => {
  const done = items.filter((i) => i.status === "done" && i.outUrl);
  done.forEach((i, idx) => {
    setTimeout(() => {
      const a = document.createElement("a");
      a.href = i.outUrl;
      a.download = i.outName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }, idx * 250); // stagger so the browser doesn't drop downloads
  });
});

els.clear.addEventListener("click", () => {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.status === "done" || it.status === "error") {
      if (it.outUrl) URL.revokeObjectURL(it.outUrl);
      it.el.remove();
      items.splice(i, 1);
    }
  }
  els.queueActions.hidden = items.length === 0;
});

refreshStatus();
