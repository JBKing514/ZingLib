const imagePattern = /\.(jpe?g|png|webp|avif|gif)$/i;
const archivePattern = /\.(zip|cbz|cbr)$/i;
const comicInfoPattern = /^comicinfo\.xml$/i;

// The backend's page cap. Keep in sync with MAX_GALLERY_PAGES in
// webapi/services/local_upload_service.py.
const MAX_GALLERY_PAGES = 10000;

// Keep in sync with _MAX_COMPONENT_BYTES in webapi/services/local_lib_service.py.
const MAX_NAME_BYTES = 255;

const DEFAULT_LOOSE_NAME = "Imported_Gallery";

/** One canonical spelling for every name that becomes a library path. */
export function normalizeGalleryName(raw) {
  return String(raw ?? "").trim();
}

/**
 * Validate a user-edited gallery name before it is used as a destination path.
 *
 * The backend also rejects these names, but asking here avoids a useless
 * round trip and lets the dialog show the reason next to the input. Returns an
 * empty string when the name is acceptable, otherwise a stable reason code.
 *
 * Leading/trailing whitespace is rejected rather than silently trimmed: the
 * backend strips the whole submitted string but not its individual segments,
 * so a name like `" fine "` would stage into `fine ` and then commit from
 * `fine` -- a guaranteed 404. Every path segment produced here is normalised
 * the same way, so what the user sees is exactly what gets uploaded.
 */
export function validateGalleryName(raw) {
  const original = String(raw ?? "");
  const name = normalizeGalleryName(original);
  if (!name) return "empty";
  if (original !== name) return "whitespace";
  if (name === "." || name === "..") return "dot";
  if (name.includes("/") || name.includes("\\")) return "separator";
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(name)) return "control";
  if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) return "too_long";
  return "";
}

/**
 * Normalise one picked item to `{ file, path }`.
 *
 * Callers can pass either a browser File (its `webkitRelativePath` is used) or
 * an explicit `{ file, path }` entry produced by the drag-directory walker
 * below. Explicit paths are the only way to keep a dropped folder's shape when
 * the browser exposes no `webkitRelativePath` for the item.
 */
function normalizeEntry(input) {
  if (!input) return null;
  if (input.file && typeof input.path === "string") {
    return { file: input.file, path: normalizeRelativePath(input.path) };
  }
  const file = input;
  const name = String(file?.name || "");
  const raw = String(file?.webkitRelativePath || "").replace(/\\/g, "/");
  return { file, path: normalizeRelativePath(raw || name) };
}

/**
 * Trim every segment of a picked relative path. The backend's
 * `_safe_rel_file_path` strips only the whole string, so inner segments with
 * stray spaces would stage under one name and be committed under another.
 */
/**
 * Trim every segment of a picked relative path. The backend's
 * `_safe_rel_file_path` strips only the whole string, so inner segments with
 * stray spaces would stage under one name and be committed under another.
 *
 * Deliberately does NOT drop `.` / `..` segments: a client-side filter would
 * hide traversal attempts from the user, so `describeLocalFiles()` keeps
 * flagging them as `invalid_path` instead.
 */
export function normalizeRelativePath(raw) {
  return String(raw || "")
    .replace(/\\/g, "/")
    .split("/")
    .map((segment) => segment.trim())
    .filter(Boolean)
    .join("/");
}

/**
 * Build the review list from browser File metadata alone, *before* any network
 * request. It mirrors the backend contract in
 * services/local_upload_service.py: a leaf folder is a gallery when it holds
 * at least one image and has no subfolder; unsupported sidecars are left out
 * without rejecting the gallery.
 *
 * Returns `{ rows, ignored }`:
 *  - `rows` are the galleries the user can review/select/upload. Each row
 *    carries the library path it will land on, so `files` is exactly the set
 *    uploaded for that row.
 *  - `ignored` is a transparent audit trail: `{ path, reason }` for every item
 *    that was deliberately not imported, so the UI can explain "you picked
 *    this but it will not be uploaded" instead of silently dropping it.
 */
export function describeLocalFiles(entries, options = {}) {
  const rawLooseName = String(options.looseName ?? DEFAULT_LOOSE_NAME);
  const looseName = normalizeGalleryName(rawLooseName);
  const ignored = [];
  const folders = new Map();

  const note = (path, reason) => ignored.push({ path: String(path || ""), reason });

  for (const raw of entries || []) {
    const item = normalizeEntry(raw);
    if (!item) {
      note("", "invalid_path");
      continue;
    }
    const parts = item.path.split("/").filter(Boolean);
    if (!parts.length || parts.some((p) => p === "." || p === "..")) {
      note(item.path, "invalid_path");
      continue;
    }
    const name = parts[parts.length - 1];
    const parent = parts.slice(0, -1).join("/");
    if (!imagePattern.test(name) && !archivePattern.test(name) && !comicInfoPattern.test(name)) {
      note(item.path, "unsupported_file");
      continue;
    }
    if (!folders.has(parent)) folders.set(parent, []);
    folders.get(parent).push({ file: item.file, name, path: item.path });
  }

  const knownFolders = new Set(folders.keys());
  const rows = [];

  for (const [folder, allEntries] of folders) {
    const images = allEntries.filter((e) => imagePattern.test(e.name));
    const archives = allEntries.filter((e) => archivePattern.test(e.name));
    const comicInfo = allEntries.filter((e) => comicInfoPattern.test(e.name));
    const hasSubfolder = [...knownFolders].some((k) => k.startsWith(`${folder}/`));

    // A nested archive is its own gallery. Only the archived file is uploaded
    // for that row -- sibling images stay with the folder gallery below.
    for (const entry of archives) {
      const archivePath = folder ? `${folder}/${entry.name}` : entry.name;
      const cbr = /\.cbr$/i.test(entry.name);
      if (cbr) note(archivePath, "unsupported_archive");
      rows.push({
        path: archivePath,
        name: entry.name.replace(archivePattern, ""),
        kind: "archive",
        page_count: null,
        ingestable: !cbr,
        files: [entry],
      });
    }

    // A folder that also holds subfolders is a container, not a gallery. The
    // child folders become their own rows; explain why these images were not
    // imported instead of dropping them in silence.
    if (hasSubfolder) {
      for (const e of [...images, ...comicInfo]) note(e.path, "parent_with_children");
      continue;
    }

    if (!images.length) {
      for (const e of comicInfo) note(e.path, "no_images");
      continue;
    }

    // Positive selection: only formats the server consumes are uploaded.
    // `metadata`, README, NFO and other sidecars neither reject the gallery
    // nor consume transfer/storage.
    if (folder) {
      rows.push({
        path: folder,
        name: folder.split("/").pop(),
        kind: "folder",
        page_count: images.length,
        ingestable: true,
        files: [...images, ...comicInfo],
      });
    }
    // Loose images (``folder === ""``) are grouped below into one editable
    // gallery instead of being discarded -- the old behaviour lost every
    // directly-picked/dropped image without telling the user.
  }

  const looseImages = folders.get("")?.filter((e) => imagePattern.test(e.name)) || [];
  if (looseImages.length) {
    // Validate the raw user input: padded names are rejected instead of being
    // quietly trimmed into a different destination than the one shown.
    const invalid = validateGalleryName(rawLooseName);
    // A duplicate path would give two Vue rows the same key and make the
    // checkbox state cascade between unrelated galleries. Reject it here.
    const clash = rows.some((row) => row.path === looseName);
    if (invalid || clash) {
      for (const e of looseImages) note(e.path, "invalid_loose_name");
    } else {
      rows.push({
        path: looseName,
        name: looseName,
        kind: "folder",
        page_count: looseImages.length,
        ingestable: true,
        loose: true,
        files: looseImages.map((e) => ({ file: e.file, path: `${looseName}/${e.name}` })),
      });
    }
  }

  const decorated = rows
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }))
    .map((row) => ({
      ...row,
      over_limit: row.page_count != null && row.page_count > MAX_GALLERY_PAGES,
      state: "",
      done: 0,
      pct: 0,
    }));

  for (const row of decorated) {
    if (row.over_limit) note(row.path, "over_limit");
  }

  return { rows: decorated, ignored };
}

/**
 * Recursively read a drag/drop DataTransfer into explicit `{ file, path }`
 * entries.
 *
 * `DataTransferItem.webkitGetAsEntry()` is the only way to recover a dropped
 * directory tree (and its relative paths) in Chromium/Firefox. When it is
 * unavailable we fall back to `dataTransfer.files` and keep whatever
 * `webkitRelativePath` the browser gave us, recording unreadable/empty/duplicate
 * paths in `ignored` so the dialog can explain them.
 */
export async function readDataTransferEntries(dataTransfer) {
  const entries = [];
  const ignored = [];
  const seen = new Set();

  const addEntry = (file, rawPath) => {
    // Normalise at the entry boundary so stored paths, dedup and removeRow
    // all agree with the paths describeLocalFiles() later produces.
    const path = normalizeRelativePath(rawPath || file?.name || "");
    if (!path) {
      ignored.push({ path: "", reason: "invalid_path" });
      return;
    }
    if (seen.has(path)) {
      ignored.push({ path, reason: "duplicate" });
      return;
    }
    seen.add(path);
    entries.push({ file, path });
  };

  const items = dataTransfer?.items ? Array.from(dataTransfer.items) : [];
  const canWalk = items.some((item) => typeof item?.webkitGetAsEntry === "function");

  if (!canWalk) {
    for (const file of Array.from(dataTransfer?.files || [])) {
      addEntry(file, String(file?.webkitRelativePath || file?.name || ""));
    }
    return { entries, ignored };
  }

  const readFile = (entry) => new Promise((resolve, reject) => entry.file(resolve, reject));
  const readChildren = async (reader) => {
    const all = [];
    // readEntries returns successive batches; an empty batch ends the stream.
    // The guard keeps a pathological directory from hanging the UI forever.
    for (let guard = 0; guard < 20000; guard += 1) {
      const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch?.length) break;
      all.push(...batch);
    }
    return all;
  };

  const walk = async (entry, prefix) => {
    const path = normalizeRelativePath(prefix ? `${prefix}/${entry.name}` : entry.name);
    if (entry.isFile) {
      try {
        addEntry(await readFile(entry), path);
      } catch {
        ignored.push({ path, reason: "unreadable" });
      }
      return;
    }
    if (entry.isDirectory) {
      const children = await readChildren(entry.createReader());
      if (!children.length) ignored.push({ path, reason: "empty_folder" });
      for (const child of children) await walk(child, path);
    }
  };

  await Promise.all(items.map(async (item) => {
    const entry = typeof item?.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null;
    if (entry) {
      await walk(entry, "");
      return;
    }
    const file = typeof item?.getAsFile === "function" ? item.getAsFile() : null;
    if (file) addEntry(file, String(file.webkitRelativePath || file.name || ""));
  }));

  return { entries, ignored };
}

/**
 * Split one gallery's files into request-sized batches.
 *
 * The per-request page ceiling is gone, so the only reason to chunk is to keep
 * an individual HTTP body (and its multipart parse) bounded. Progress is
 * reported per gallery by the caller; chunking is an implementation detail.
 */
export function uploadChunks(entries, count = 200, bytes = 32 * 1024 * 1024) {
  const chunks = [];
  let chunk = [];
  let size = 0;
  for (const entry of entries) {
    if (chunk.length && (chunk.length >= count || size + entry.file.size > bytes)) {
      chunks.push(chunk);
      chunk = [];
      size = 0;
    }
    chunk.push(entry);
    size += entry.file.size || 0;
  }
  if (chunk.length) chunks.push(chunk);
  return chunks;
}

/**
 * Merge newly picked items into the dialog's pending list.
 *
 * Every incoming path is normalised FIRST, then de-duplicated against the
 * stored list -- so `Series/001.jpg` and ` Series /001.jpg` collapse into one
 * entry instead of staging the same file twice. Items with an empty
 * normalised path are reported as `invalid_path` rather than stored.
 */
export function appendUploadEntries(existing, incoming) {
  const entries = [...(existing || [])];
  const ignored = [];
  const seen = new Set(entries.map((e) => e.path));
  for (const entry of incoming || []) {
    const path = normalizeRelativePath(entry?.path || entry?.file?.name || "");
    if (!path) {
      ignored.push({ path: String(entry?.path || ""), reason: "invalid_path" });
      continue;
    }
    if (seen.has(path)) {
      ignored.push({ path, reason: "duplicate" });
      continue;
    }
    seen.add(path);
    entries.push({ file: entry.file, path });
  }
  return { entries, ignored };
}

/**
 * Stable identity for a review row's selection state.
 *
 * A folder/archive row is identified by its path, but the loose-image row's
 * path changes whenever the user edits its name. Treating it as a new row on
 * every keystroke would silently re-check galleries the user had unchecked.
 */
export function uploadRowKey(row) {
  return row?.loose ? "__loose__" : `path:${row?.path || ""}`;
}

/**
 * Carry selection across a recompute (append, rename, remove).
 *
 * Only a row that did not exist before is default-selected. An existing row
 * keeps exactly the user's current choice, including "unchecked"; rows that
 * cannot be uploaded are never selected.
 *
 * The previous map is carried over as-is: a row that is temporarily absent
 * (the loose row while its name is in an invalid editing state, say `""` or
 * `"My "`) keeps its remembered choice instead of returning as a
 * default-selected "new" row. Only `removeRow()` deletes a key, so a row the
 * user explicitly removed is a new row if picked again.
 */
export function mergeUploadSelection(previous, rows) {
  const next = previous instanceof Map ? new Map(previous) : new Map();
  for (const row of rows || []) {
    const key = uploadRowKey(row);
    const selectable = !!row.ingestable && !row.over_limit;
    const hadPrevious = previous instanceof Map && previous.has(key);
    next.set(key, selectable && (hadPrevious ? !!previous.get(key) : true));
  }
  return next;
}

/**
 * Paths of the currently selected rows, in review order.
 *
 * The selectable filter is a backstop: a remembered `true` for a row that has
 * become un-uploadable (`.cbr`, over-limit) never reaches `checkedPaths`.
 */
export function selectedPathsFrom(selection, rows) {
  return (rows || [])
    .filter((row) => !!selection?.get(uploadRowKey(row)) && row.ingestable && !row.over_limit)
    .map((row) => row.path);
}
