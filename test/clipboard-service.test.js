import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyClipboardPayload,
  clipboardFingerprint,
  clipboardPreview
} from "../server/clipboard-service.js";

test("clipboard classification keeps rich text as text", () => {
  assert.equal(classifyClipboardPayload({
    text: "hello",
    supportAssets: [{ kind: "rich-text", fileName: "hello.rtf", bytes: 120 }]
  }), "text");
});

test("clipboard classification detects screenshots, files and mixed payloads", () => {
  assert.equal(classifyClipboardPayload({ assets: [{ fileName: "shot.png", bytes: 10, width: 20, height: 10 }] }), "image");
  assert.equal(classifyClipboardPayload({ files: [{ path: "/tmp/a.txt", name: "a.txt", size: 3 }] }), "files");
  assert.equal(classifyClipboardPayload({ text: "caption", assets: [{ fileName: "shot.png", bytes: 10 }] }), "mixed");
});

test("clipboard fingerprint ignores volatile ids and file names", () => {
  const base = {
    text: "same text",
    types: [{ type: "public.utf8-plain-text", size: 9 }],
    files: [{ path: "/tmp/report.pdf", size: 42 }],
    assets: [{ fileName: "one.png", sourceType: "public.png", bytes: 20, width: 2, height: 3 }],
    supportAssets: [{ fileName: "one.rtf", sourceType: "public.rtf", bytes: 8 }]
  };
  assert.equal(
    clipboardFingerprint({ ...base, id: "capture-a" }),
    clipboardFingerprint({
      ...base,
      id: "capture-b",
      assets: [{ ...base.assets[0], fileName: "two.png" }],
      supportAssets: [{ ...base.supportAssets[0], fileName: "two.rtf" }]
    })
  );
});

test("clipboard preview prefers text then file names and image dimensions", () => {
  assert.equal(clipboardPreview({ text: "first line\nsecond line" }), "first line");
  assert.equal(clipboardPreview({ files: [{ name: "notes.md", path: "/tmp/notes.md" }] }), "notes.md");
  assert.equal(clipboardPreview({ assets: [{ width: 1440, height: 900 }] }), "图片 · 1440×900");
});
