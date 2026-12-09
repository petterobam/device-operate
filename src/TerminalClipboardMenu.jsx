import React, { useEffect, useRef } from "react";
import { ClipboardPaste, Copy, MousePointer2 } from "lucide-react";
import { terminalClipboardShortcutLabel } from "./terminal-clipboard.js";
import "./terminal-clipboard.css";

export default function TerminalClipboardMenu({ menu, hasSelection, canPaste, onCopy, onPaste, onSelectAll, onClose }) {
  const menuRef = useRef(null);
  useEffect(() => {
    if (!menu) return undefined;
    const handlePointerDown = (event) => {
      if (!menuRef.current?.contains(event.target)) onClose?.();
    };
    const handleKeyDown = (event) => {
      if (event.key === "Escape") onClose?.();
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [menu, onClose]);
  if (!menu) return null;
  const menuWidth = 188;
  const menuHeight = 126;
  return (
    <div
      ref={menuRef}
      className="terminalClipboardMenu"
      style={{ left: Math.max(5, Math.min(menu.x, menu.width - menuWidth - 5)), top: Math.max(5, Math.min(menu.y, menu.height - menuHeight - 5)) }}
      onMouseDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <header><span>Clipboard</span><span>{hasSelection ? "已选择文本" : "未选择文本"}</span></header>
      <button type="button" disabled={!hasSelection} onClick={() => { onCopy(); onClose(); }}><Copy size={13} /><span>复制</span><kbd>{terminalClipboardShortcutLabel("copy")}</kbd></button>
      <button type="button" disabled={!canPaste} onClick={() => { onPaste(); onClose(); }}><ClipboardPaste size={13} /><span>粘贴</span><kbd>{terminalClipboardShortcutLabel("paste")}</kbd></button>
      <button type="button" onClick={() => { onSelectAll(); onClose(); }}><MousePointer2 size={13} /><span>全选终端输出</span><kbd>{terminalClipboardShortcutLabel("select-all")}</kbd></button>
    </div>
  );
}
