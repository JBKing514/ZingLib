import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import {
  appendUploadEntries,
  describeLocalFiles,
  mergeUploadSelection,
  normalizeGalleryName,
  normalizeRelativePath,
  readDataTransferEntries,
  selectedPathsFrom,
  uploadChunks,
  uploadRowKey,
  validateGalleryName,
} from "./src/utils/localUpload.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

function sfcScript(path) {
  const src = read(path);
  return src.slice(src.indexOf("<script setup>") + "<script setup>".length, src.indexOf("</script>"));
}

function file(path, size = 1) {
  return { name: path.split("/").pop(), webkitRelativePath: path, size };
}

const reasons = (result) => result.ignored.map((x) => x.reason).sort();

test("folder detection keeps supported files and explains ignored sidecars", () => {
  const result = describeLocalFiles([
    file("Gallery/001.jpg"),
    file("Gallery/ComicInfo.xml"),
    file("Gallery/metadata", 0),
    file("Gallery/notes.txt"),
  ]);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].path, "Gallery");
  assert.equal(result.rows[0].kind, "folder");
  assert.equal(result.rows[0].page_count, 1);
  assert.deepEqual(result.rows[0].files.map((entry) => entry.name).sort(), ["001.jpg", "ComicInfo.xml"]);
  assert.deepEqual(result.ignored.map((x) => x.path).sort(), ["Gallery/metadata", "Gallery/notes.txt"]);
  assert.deepEqual(reasons(result), ["unsupported_file", "unsupported_file"]);
});

test("a folder with no supported image is rejected with a reason", () => {
  const result = describeLocalFiles([
    file("Documents/metadata", 0),
    file("Documents/notes.txt"),
    file("Documents/ComicInfo.xml"),
  ]);
  assert.equal(result.rows.length, 0);
  assert.deepEqual(reasons(result), ["no_images", "unsupported_file", "unsupported_file"]);
});

test("root-level archives become one gallery row each with a usable relative path", () => {
  const result = describeLocalFiles([file("Delta.zip", 10), file("Echo.cbz", 20)]);
  assert.deepEqual(result.rows.map((r) => r.path), ["Delta.zip", "Echo.cbz"]);
  assert.deepEqual(result.rows.map((r) => r.kind), ["archive", "archive"]);
  assert.deepEqual(result.rows.map((r) => r.name), ["Delta", "Echo"]);
  assert.ok(result.rows.every((r) => r.ingestable));
  assert.deepEqual(result.rows[0].files.map((e) => e.path), ["Delta.zip"]);
});

test("cbr stays visible as a non-ingestable row and is reported as ignored", () => {
  const result = describeLocalFiles([file("Old.cbr", 5), file("Good.cbz", 5)]);
  const cbr = result.rows.find((r) => r.path === "Old.cbr");
  assert.ok(cbr);
  assert.equal(cbr.ingestable, false);
  assert.equal(cbr.kind, "archive");
  assert.ok(result.ignored.some((x) => x.path === "Old.cbr" && x.reason === "unsupported_archive"));
  assert.equal(result.rows.find((r) => r.path === "Good.cbz").ingestable, true);
});

test("loose images are grouped into one editable gallery with a default name", () => {
  const result = describeLocalFiles([file("001.jpg"), file("002.png"), file("cover.webp")]);
  assert.equal(result.rows.length, 1);
  const row = result.rows[0];
  assert.equal(row.loose, true);
  assert.equal(row.path, "Imported_Gallery");
  assert.equal(row.name, "Imported_Gallery");
  assert.equal(row.page_count, 3);
  assert.deepEqual(row.files.map((e) => e.path).sort(), [
    "Imported_Gallery/001.jpg",
    "Imported_Gallery/002.png",
    "Imported_Gallery/cover.webp",
  ]);
});

test("loose images adopt a custom, validated gallery name", () => {
  const result = describeLocalFiles([file("a.jpg"), file("b.jpg")], { looseName: "My Album" });
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].path, "My Album");
  assert.deepEqual(result.rows[0].files.map((e) => e.path).sort(), ["My Album/a.jpg", "My Album/b.jpg"]);
  assert.equal(result.ignored.length, 0);
});

test("invalid loose name is refused and reported instead of silently uploading", () => {
  const result = describeLocalFiles([file("a.jpg")], { looseName: "../escape" });
  assert.equal(result.rows.length, 0);
  assert.deepEqual(reasons(result), ["invalid_loose_name"]);
});

test("gallery-name validation rejects traversal, control characters and overlong names", () => {
  assert.equal(validateGalleryName(" fine "), "whitespace");
  assert.equal(validateGalleryName("fine\t"), "whitespace");
  assert.equal(validateGalleryName("fine"), "");
  assert.equal(normalizeGalleryName("  fine  "), "fine");
  assert.equal(validateGalleryName(""), "empty");
  assert.equal(validateGalleryName("   "), "empty");
  assert.equal(validateGalleryName("."), "dot");
  assert.equal(validateGalleryName(".."), "dot");
  assert.equal(validateGalleryName("a/b"), "separator");
  assert.equal(validateGalleryName("a\\b"), "separator");
  assert.equal(validateGalleryName("bad\u0000name"), "control");
  assert.equal(validateGalleryName("x".repeat(256)), "too_long");
  assert.equal(validateGalleryName("漫".repeat(86)), "too_long");
});

test("whitespace-padded loose names never reach a path or relative_paths", () => {
  for (const padded of [" fine ", "fine\t", "\tfine"]) {
    const result = describeLocalFiles([file("a.jpg")], { looseName: padded });
    assert.equal(result.rows.length, 0, `padded name ${JSON.stringify(padded)} must be refused`);
    assert.deepEqual(reasons(result), ["invalid_loose_name"]);
  }
  const clean = describeLocalFiles([file("a.jpg")], { looseName: "fine" });
  assert.equal(clean.rows[0].path, "fine");
  assert.equal(clean.rows[0].name, "fine");
  assert.deepEqual(clean.rows[0].files.map((e) => e.path), ["fine/a.jpg"]);
});

test("path segments from directory traversal are normalised consistently", () => {
  const result = describeLocalFiles([
    { file: { name: "001.jpg", size: 1 }, path: " Series / Vol 1 / 001.jpg " },
  ]);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].path, "Series/Vol 1");
  assert.equal(result.rows[0].name, "Vol 1");
  assert.deepEqual(result.rows[0].files.map((e) => e.path), ["Series/Vol 1/001.jpg"]);
});

test("a loose gallery name clashing with an existing folder is refused", () => {
  const result = describeLocalFiles([file("Folder/001.jpg"), file("loose.jpg")], { looseName: "Folder" });
  assert.deepEqual(result.rows.map((r) => r.path), ["Folder"]);
  assert.ok(result.ignored.some((x) => x.path === "loose.jpg" && x.reason === "invalid_loose_name"));
});

// --- Selection state across recompute (review round 1 blocker) ---------------

test("selection keys keep the loose row stable across a rename", () => {
  const loose = { path: "Imported_1", name: "Imported_1", kind: "folder", loose: true, ingestable: true };
  const folder = { path: "Album", name: "Album", kind: "folder", ingestable: true };
  const archive = { path: "Book.cbz", name: "Book", kind: "archive", ingestable: true };
  assert.equal(uploadRowKey(loose), "__loose__");
  assert.equal(uploadRowKey(folder), "path:Album");

  let selection = mergeUploadSelection(new Map(), [loose, folder, archive]);
  assert.deepEqual(selectedPathsFrom(selection, [loose, folder, archive]), ["Imported_1", "Album", "Book.cbz"]);

  // The user unchecks the folder, then appends a new archive.
  selection.set("path:Album", false);
  const nextArchive = { path: "New.cbz", name: "New", kind: "archive", ingestable: true };
  const appended = [loose, folder, archive, nextArchive];
  selection = mergeUploadSelection(selection, appended);
  assert.deepEqual(selectedPathsFrom(selection, appended), ["Imported_1", "Book.cbz", "New.cbz"]);

  // Renaming the loose row keeps its key, so its checked state must survive.
  const renamed = { ...loose, path: "My Album", name: "My Album" };
  selection = mergeUploadSelection(selection, [renamed, folder, archive, nextArchive]);
  assert.deepEqual(selectedPathsFrom(selection, [renamed, folder, archive, nextArchive]), ["My Album", "Book.cbz", "New.cbz"]);
});

test("mergeUploadSelection never selects un-ingestable or over-limit rows", () => {
  const rows = [
    { path: "Bad.cbr", kind: "archive", ingestable: false },
    { path: "Huge", kind: "folder", ingestable: true, over_limit: true },
    { path: "Good", kind: "folder", ingestable: true },
  ];
  const selection = mergeUploadSelection(new Map(), rows);
  assert.deepEqual(selectedPathsFrom(selection, rows), ["Good"]);
});

test("loose-row selection survives transient invalid name states (AB round 2)", () => {
  const entries = [file("a.jpg"), file("b.jpg")];
  // The user unchecks the loose row...
  const first = describeLocalFiles(entries, { looseName: "Album" });
  let selection = mergeUploadSelection(new Map(), first.rows);
  selection.set(uploadRowKey(first.rows.find((r) => r.loose)), false);
  assert.deepEqual(selectedPathsFrom(selection, first.rows), []);

  // ...then edits through the real keystroke states "" and "My ", both of
  // which make describeLocalFiles omit the loose row entirely. The remembered
  // choice must survive the gap instead of coming back default-checked.
  for (const state of ["", "My "]) {
    const during = describeLocalFiles(entries, { looseName: state });
    assert.equal(during.rows.some((r) => r.loose), false, `name ${JSON.stringify(state)} must omit the loose row`);
    selection = mergeUploadSelection(selection, during.rows);
  }
  const restored = describeLocalFiles(entries, { looseName: "My Album" });
  selection = mergeUploadSelection(selection, restored.rows);
  assert.deepEqual(selectedPathsFrom(selection, restored.rows), []);

  // An explicitly removed row is forgotten: re-adding it is a new row again.
  const removed = new Map(selection);
  removed.delete(uploadRowKey(restored.rows.find((r) => r.loose)));
  const reAdded = mergeUploadSelection(removed, restored.rows);
  assert.deepEqual(selectedPathsFrom(reAdded, restored.rows), ["My Album"]);

  // A remembered true never leaks onto a row that has become un-uploadable.
  const cbrish = { ...restored.rows.find((r) => r.loose), ingestable: false };
  assert.deepEqual(selectedPathsFrom(selection, [cbrish]), []);
});

test("clearAll and resetSession both reset the selection explicitly (AB round 3)", () => {
  // mergeUploadSelection keeps remembered keys, so clearAll must forget the
  // whole selection itself; otherwise a cleared-and-re-added gallery keeps
  // its old unchecked state (the "__loose__" key even pins every fresh loose
  // image unchecked after a clear).
  const script = sfcScript("./src/components/tools/LocalUploadDialog.vue");
  for (const fn of ["clearAll", "resetSession"]) {
    const body = script.match(new RegExp(`function ${fn}\\(\\)[^{]*\\{([\\s\\S]*?)\\n\\}`));
    assert.ok(body, `${fn}() must exist in the dialog script`);
    assert.match(body[1], /selection\.value = new Map\(\);/, `${fn}() must reset selection.value explicitly`);
  }
  const clearBody = script.match(/function clearAll\(\)[^{]*\{([\s\S]*?)\n\}/)[1];
  assert.ok(
    clearBody.indexOf("selection.value = new Map();") < clearBody.indexOf("recompute()"),
    "clearAll must reset the selection before recompute() rebuilds it",
  );
});

test("clear-all then re-add restores default selection for every row (AB round 3)", () => {
  const entries = [file("Solo1.cbz"), file("loose.jpg")];
  const first = describeLocalFiles(entries, { looseName: "Album" });
  assert.deepEqual(first.rows.map((r) => r.path).sort(), ["Album", "Solo1.cbz"]);

  let selection = mergeUploadSelection(new Map(), first.rows);
  // The user unchecks the archive row AND the loose row.
  selection.set(uploadRowKey(first.rows.find((r) => r.path === "Solo1.cbz")), false);
  selection.set(uploadRowKey(first.rows.find((r) => r.loose)), false);
  assert.deepEqual(selectedPathsFrom(selection, first.rows), []);

  // clearAll(): forget everything, then the user re-adds the same archive and
  // a brand-new loose image -- both must come back default-checked.
  selection = new Map();
  const again = describeLocalFiles([file("Solo1.cbz"), file("new_loose.jpg")], { looseName: "Album" });
  selection = mergeUploadSelection(selection, again.rows);
  assert.deepEqual(
    selectedPathsFrom(selection, again.rows).sort(),
    ["Album", "Solo1.cbz"],
    "re-added rows must be default-selected after a clear-all",
  );

  // Contrast: keeping the map across the clear would pin the old choices.
  const kept = mergeUploadSelection(new Map(), first.rows);
  kept.set(uploadRowKey(first.rows.find((r) => r.path === "Solo1.cbz")), false);
  kept.set(uploadRowKey(first.rows.find((r) => r.loose)), false);
  const stale = mergeUploadSelection(kept, again.rows);
  assert.deepEqual(
    selectedPathsFrom(stale, again.rows),
    [],
    "the stale-map variant keeps both rows unchecked -- exactly what clearAll must not leave behind",
  );
});

test("space-variant duplicates collapse at the entry boundary and removal paths match", () => {
  const stored = appendUploadEntries([], [
    { file: { name: "001.jpg", size: 1 }, path: "Series/001.jpg" },
  ]);
  const second = appendUploadEntries(stored.entries, [
    { file: { name: "001.jpg", size: 1 }, path: " Series /001.jpg " },
  ]);
  assert.equal(second.entries.length, 1, "same file after trimming must not be stored twice");
  assert.deepEqual(second.ignored, [{ path: "Series/001.jpg", reason: "duplicate" }]);

  const described = describeLocalFiles(second.entries);
  assert.equal(described.rows.length, 1);
  assert.equal(described.rows[0].page_count, 1);
  // removeRow() matches row file paths against the stored list: every row
  // path must exist verbatim in the stored entries.
  const storedPaths = new Set(second.entries.map((e) => e.path));
  for (const filePath of described.rows[0].files.map((e) => e.path)) {
    assert.ok(storedPaths.has(filePath), `row path ${filePath} must exist in stored entries`);
  }
  // An empty normalised path is transparently refused, never stored; the
  // ignore record keeps the raw input so the user can see what was dropped.
  const empty = appendUploadEntries([], [{ file: { name: "x.jpg", size: 1 }, path: " /// " }]);
  assert.equal(empty.entries.length, 0);
  assert.deepEqual(empty.ignored, [{ path: " /// ", reason: "invalid_path" }]);
});

test("path normalisation trims segments but keeps traversal segments visible", () => {
  assert.equal(normalizeRelativePath(" Series / Vol 1 / 001.jpg "), "Series/Vol 1/001.jpg");
  // `.` / `..` are NOT dropped here: describeLocalFiles must keep flagging
  // them so traversal attempts stay visible in the ignored panel.
  assert.equal(normalizeRelativePath("a/./b"), "a/./b");
  assert.equal(normalizeRelativePath("a/../b"), "a/../b");
  assert.equal(normalizeRelativePath("///"), "");
  const result = describeLocalFiles([{ file: { name: "x.jpg", size: 1 }, path: " ../escape.jpg " }]);
  assert.deepEqual(reasons(result), ["invalid_path"]);
});


test("nested directories produce leaf-gallery rows and explain skipped parent images", () => {
  const result = describeLocalFiles([
    file("Parent/001.jpg"),
    file("Parent/Child A/001.jpg"),
    file("Parent/Child B/002.jpg"),
  ]);
  assert.deepEqual(result.rows.map((r) => r.path), ["Parent/Child A", "Parent/Child B"]);
  assert.ok(result.ignored.some((x) => x.path === "Parent/001.jpg" && x.reason === "parent_with_children"));
});

test("mixed files and folders are classified independently", () => {
  const result = describeLocalFiles([
    file("Solo.zip"),
    file("Solo.cbr"),
    file("Folder/001.jpg"),
    file("loose.jpg"),
  ]);
  assert.deepEqual(result.rows.map((r) => r.path), ["Folder", "Imported_Gallery", "Solo.cbr", "Solo.zip"]);
  assert.deepEqual(result.rows.map((r) => r.kind), ["folder", "folder", "archive", "archive"]);
  assert.deepEqual(result.rows.find((r) => r.loose).files.map((e) => e.path), ["Imported_Gallery/loose.jpg"]);
});

test("invalid relative paths are ignored, never uploaded", () => {
  const result = describeLocalFiles([
    file("../../escape.jpg"),
    file("Folder/../trick.jpg"),
    file("ok.jpg"),
  ]);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].path, "Imported_Gallery");
  assert.equal(result.ignored.filter((x) => x.reason === "invalid_path").length, 2);
});

test("explicit paths from drag traversal are accepted verbatim", () => {
  const result = describeLocalFiles([
    { file: { name: "001.jpg", size: 1 }, path: "Dropped/001.jpg" },
    { file: { name: "book.cbz", size: 1 }, path: "Dropped/book.cbz" },
  ]);
  assert.deepEqual(result.rows.map((r) => r.path), ["Dropped", "Dropped/book.cbz"]);
});

test("chunking preserves relative paths and bounds each request", () => {
  const entries = Array.from({ length: 5 }, (_, i) => ({
    file: { name: `${i}.jpg`, size: 1 },
    path: `Gallery/${i}.jpg`,
  }));
  const chunks = uploadChunks(entries, 2);
  assert.deepEqual(chunks.map((c) => c.length), [2, 2, 1]);
  assert.equal(chunks.flat().map((e) => e.path).join(","), entries.map((e) => e.path).join(","));
});

// --- Drag/drop traversal (walks a mock DataTransferItem tree) ----------------

function fileEntry(name, bytes = 1) {
  return {
    isFile: true,
    isDirectory: false,
    name,
    file: (ok) => ok({ name, size: bytes }),
  };
}

function dirEntry(name, children) {
  let consumed = false;
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => ({
      readEntries: (ok) => {
        if (consumed) return ok([]);
        consumed = true;
        return ok(children);
      },
    }),
  };
}

function itemFor(entry) {
  return { webkitGetAsEntry: () => entry, getAsFile: () => null };
}

test("drag traversal walks directories recursively and keeps relative paths", async () => {
  const tree = dirEntry("Series", [
    fileEntry("001.jpg"),
    dirEntry("Vol 2", [fileEntry("002.jpg"), fileEntry("003.png")]),
    { name: "note.txt", isFile: true, isDirectory: false, file: (_ok, err) => err(new Error("blocked")) },
    dirEntry("Empty", []),
  ]);
  const { entries, ignored } = await readDataTransferEntries({ items: [itemFor(tree)] });
  assert.deepEqual(entries.map((e) => e.path).sort(), [
    "Series/001.jpg",
    "Series/Vol 2/002.jpg",
    "Series/Vol 2/003.png",
  ]);
  assert.ok(ignored.some((x) => x.path === "Series/Empty" && x.reason === "empty_folder"));
  assert.ok(ignored.some((x) => x.path === "Series/note.txt" && x.reason === "unreadable"));
});

test("mixed drag of a file and a folder is classified together", async () => {
  const dt = {
    items: [itemFor(fileEntry("Solo.cbz")), itemFor(dirEntry("Folder", [fileEntry("001.jpg")]))],
  };
  const { entries } = await readDataTransferEntries(dt);
  const result = describeLocalFiles(entries);
  assert.deepEqual(result.rows.map((r) => r.path), ["Folder", "Solo.cbz"]);
});

test("drag traversal deduplicates paths and falls back to dataTransfer.files", async () => {
  const dup = await readDataTransferEntries({
    items: [itemFor(fileEntry("a.jpg")), itemFor(fileEntry("a.jpg"))],
  });
  assert.equal(dup.entries.length, 1);
  assert.deepEqual(dup.ignored.map((x) => x.reason), ["duplicate"]);

  const fallback = await readDataTransferEntries({
    items: [],
    files: [{ name: "x.cbz", webkitRelativePath: "", size: 1 }],
  });
  assert.deepEqual(fallback.entries.map((e) => e.path), ["x.cbz"]);
});

// --- Static UI / copy contracts ----------------------------------------------

test("the dialog imports every localUpload helper it calls (no undeclared identifiers)", () => {
  const script = sfcScript("./src/components/tools/LocalUploadDialog.vue");
  const importBlock = script.match(/import\s*\{([^}]*)\}\s*from\s*"\.\.\/\.\.\/utils\/localUpload"/);
  assert.ok(importBlock, "dialog must import helpers from utils/localUpload");
  const imported = new Set(importBlock[1].split(",").map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean));
  const utilSource = read("./src/utils/localUpload.js");
  const exportNames = (utilSource.match(/export\s+(?:async\s+)?(?:function|const)\s+(\w+)/g) || [])
    .map((m) => m.replace(/export\s+(?:async\s+)?(?:function|const)\s+/, ""));
  assert.ok(exportNames.length >= 8, "localUpload.js export discovery");
  for (const name of exportNames) {
    const callPattern = new RegExp(`(?<![\\w$."'])${name}\\s*\\(`);
    if (callPattern.test(script)) {
      assert.ok(imported.has(name), `${name} is called in the dialog but missing from the import list`);
    }
  }
  // Regression guard for the AB round-2 blocker: the identifier was called in
  // three places while absent from the import list.
  assert.ok(imported.has("uploadRowKey"), "uploadRowKey must be explicitly imported");
});

test("the built bundle contains no undeclared uploadRowKey call", () => {
  const distDir = new URL("./dist/assets/", import.meta.url);
  if (!existsSync(distDir)) return; // built artifact optional for a source-only run
  const bundles = readdirSync(distDir).filter((f) => /^index-.*\.js$/.test(f));
  if (!bundles.length) return;
  const bundle = readFileSync(new URL(`./dist/assets/${bundles[0]}`, import.meta.url), "utf8");
  const occurrences = bundle.match(/uploadRowKey/g) || [];
  if (!occurrences.length) return; // properly imported identifiers are minified away
  // A surviving name must at least come with its own declaration; bare call
  // sites without one throw ReferenceError at runtime (AB round 2 evidence).
  assert.match(bundle, /function uploadRowKey|uploadRowKey\s*=/);
});

test("the reusable upload dialog exposes drag, dual buttons and close protection", () => {
  const dlg = read("./src/components/tools/LocalUploadDialog.vue");
  const walker = read("./src/utils/localUpload.js");
  assert.ok(walker.includes("webkitGetAsEntry"), "directory walker must use webkitGetAsEntry");
  for (const needle of [
    "dragenter",
    "dragover",
    "dragleave",
    "@drop",
    "readDataTransferEntries",
    "webkitdirectory",
    'accept=".zip,.cbz,.jpg,.jpeg,.png,.webp,.avif,.gif"',
    't("tools.upload.pick_files")',
    't("tools.upload.pick_folder")',
    "const uploadFinished = ref(false)",
    "uploadFinished ? finishReview() : startUpload()",
    "row.errorText",
    "detail?.code === \"no_recognizable_images\"",
    "detailText.includes(\"gallery has no readable images\")",
    "validateGalleryName",
    "mergeUploadSelection",
    "selectedPathsFrom",
    "uploadRowKey",
    "@keydown.enter.prevent=\"onDropzoneClick\"",
    "@keydown.space.prevent=\"onDropzoneClick\"",
  ]) {
    assert.ok(dlg.includes(needle), `missing dialog contract: ${needle}`);
  }
  const tail = dlg.slice(dlg.indexOf("async function startUpload"), dlg.indexOf("function finishReview"));
  assert.doesNotMatch(tail, /reviewOpen\.value = false/);
  assert.match(tail, /uploadFinished\.value = true/);
});

test("the file manager entry opens the shared dialog with the current directory", () => {
  const panel = read("./src/components/tools/ToolsUploadPanel.vue");
  assert.match(panel, /openDialog\(props\.targetPath/);
  assert.match(panel, /emit\("uploaded"\)/);
});

test("all upload entry points open the dialog", () => {
  const dashboard = read("./src/views/DashboardScopePage.vue");
  assert.match(dashboard, /useUploadDialogStore/);
  assert.match(dashboard, /openDialog\("", \(\) =>/);
  assert.match(dashboard, /resetHomeFeed/);
  const wizard = read("./src/components/SetupWizard.vue");
  assert.match(wizard, /useUploadDialogStore/);
  assert.match(wizard, /openDialog\(""\)/);
  const app = read("./src/App.vue");
  assert.match(app, /LocalUploadDialog/);
});

test("the dialog cannot append after the upload has finished", () => {
  const dlg = read("./src/components/tools/LocalUploadDialog.vue");
  const body = dlg.slice(dlg.indexOf("function appendEntries"), dlg.indexOf("function onFilesPicked"));
  assert.match(body, /if \(uploadFinished\.value\) return/);
  const drop = dlg.slice(dlg.indexOf("async function onDrop"), dlg.indexOf("function toggle"));
  assert.match(drop, /uploadFinished\.value/);
});

test("zh and en share the same upload i18n keys", () => {
  const zh = JSON.parse(read("./src/i18n/zh.json"));
  const en = JSON.parse(read("./src/i18n/en.json"));
  const keys = (obj) => Object.keys(obj).filter((k) => k.startsWith("tools.upload.")).sort();
  assert.deepEqual(keys(zh), keys(en));
  assert.ok(keys(zh).includes("tools.upload.pick_files"));
  assert.ok(keys(zh).includes("tools.upload.ignored.title"));
  assert.ok(keys(zh).includes("tools.upload.ignored.reason.parent_with_children"));
});
