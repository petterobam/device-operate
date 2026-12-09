import assert from "node:assert/strict";
import test from "node:test";
import { resolveTerminalClipboardAction } from "../src/terminal-clipboard.js";

function keyEvent(overrides = {}) {
  return {
    type: "keydown",
    key: "",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...overrides
  };
}

test("terminal copy shortcuts preserve selection and shell interrupt semantics", () => {
  assert.equal(resolveTerminalClipboardAction(keyEvent({ key: "c", metaKey: true }), true), "copy");
  assert.equal(resolveTerminalClipboardAction(keyEvent({ key: "c", metaKey: true }), false), null);
  assert.equal(resolveTerminalClipboardAction(keyEvent({ key: "c", ctrlKey: true }), true), null);
  assert.equal(resolveTerminalClipboardAction(keyEvent({ key: "c", ctrlKey: true, shiftKey: true }), true), "copy");
});

test("terminal paste and select-all shortcuts are recognized", () => {
  assert.equal(resolveTerminalClipboardAction(keyEvent({ key: "v", metaKey: true }), false), "paste");
  assert.equal(resolveTerminalClipboardAction(keyEvent({ key: "v", ctrlKey: true, shiftKey: true }), false), "paste");
  assert.equal(resolveTerminalClipboardAction(keyEvent({ key: "Insert", shiftKey: true }), false), "paste");
  assert.equal(resolveTerminalClipboardAction(keyEvent({ key: "a", metaKey: true }), false), "select-all");
  assert.equal(resolveTerminalClipboardAction(keyEvent({ key: "a", ctrlKey: true, shiftKey: true }), false), "select-all");
  assert.equal(resolveTerminalClipboardAction(keyEvent({ key: "a", ctrlKey: true }), false), null);
});

test("terminal clipboard shortcuts ignore non-keydown events", () => {
  assert.equal(resolveTerminalClipboardAction(keyEvent({ type: "keyup", key: "v", metaKey: true }), false), null);
});
