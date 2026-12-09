import assert from "node:assert/strict";
import test from "node:test";
import { createTerminalInputQueue } from "../src/terminal-input-queue.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("terminal input batches stay in order while requests overlap", async () => {
  const received = [];
  let active = 0;
  let maxActive = 0;
  let scheduled = null;
  const queue = createTerminalInputQueue({
    send: async (data) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await sleep(data === "first" ? 30 : 1);
      received.push(data);
      active -= 1;
    },
    schedule: (callback) => {
      scheduled = callback;
      return callback;
    },
    cancel: () => {
      scheduled = null;
    }
  });

  queue.enqueue("first");
  scheduled();
  queue.enqueue("second");
  scheduled();
  await queue.flush();

  assert.deepEqual(received, ["first", "second"]);
  assert.equal(maxActive, 1);
});

test("terminal input queue reports failures and continues with later input", async () => {
  const errors = [];
  const received = [];
  const queue = createTerminalInputQueue({
    send: async (data) => {
      if (data === "bad") throw new Error("send failed");
      received.push(data);
    },
    onError: (error) => errors.push(error.message)
  });

  queue.enqueue("bad");
  await queue.flush();
  queue.enqueue("good");
  await queue.flush();

  assert.deepEqual(errors, ["send failed"]);
  assert.deepEqual(received, ["good"]);
});
