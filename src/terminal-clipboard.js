function fallbackCopy(text) {
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand?.("copy") || false;
  textarea.remove();
  if (!copied) throw new Error("系统拒绝了复制操作");
}

export async function writeClipboardText(text) {
  const value = String(text ?? "");
  if (!value) return false;
  if (window.deviceOperate?.clipboard?.writeText) {
    await window.deviceOperate.clipboard.writeText(value);
    return true;
  }
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Fall through to the legacy path when browser permissions are unavailable.
    }
  }
  fallbackCopy(value);
  return true;
}

export async function readClipboardText() {
  if (window.deviceOperate?.clipboard?.readText) {
    return String(await window.deviceOperate.clipboard.readText() || "");
  }
  if (navigator.clipboard?.readText) {
    return String(await navigator.clipboard.readText() || "");
  }
  throw new Error("当前环境无法读取剪贴板，请使用应用内终端");
}

/**
 * Resolve terminal clipboard shortcuts without stealing shell control keys.
 * Ctrl+C remains SIGINT; Ctrl+Shift+C is copy, matching common terminals.
 */
export function resolveTerminalClipboardAction(event, hasSelection) {
  if (!event || event.type !== "keydown") return null;
  const key = String(event.key || "").toLowerCase();
  const copyShortcut = (event.metaKey && !event.ctrlKey && key === "c") || (event.ctrlKey && event.shiftKey && key === "c");
  const pasteShortcut = (event.metaKey && !event.ctrlKey && key === "v") || (event.ctrlKey && event.shiftKey && key === "v") || (event.shiftKey && key === "insert");
  const selectAllShortcut = (event.metaKey && !event.ctrlKey && key === "a") || (event.ctrlKey && event.shiftKey && key === "a");
  if (event.ctrlKey && !event.shiftKey && key === "c") return null;
  if (copyShortcut) return hasSelection ? "copy" : null;
  if (pasteShortcut) return "paste";
  if (selectAllShortcut) return "select-all";
  return null;
}

export function terminalClipboardShortcutLabel(action) {
  const platform = navigator.platform || "";
  const command = /Mac|iPhone|iPad|iPod/i.test(platform) ? "⌘" : "Ctrl+Shift+";
  if (action === "copy") return `${command}C`;
  if (action === "paste") return `${command}V`;
  if (action === "select-all") return `${command}A`;
  return "";
}
