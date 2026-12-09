import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  Clock3,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  Files,
  FolderOpen,
  Image as ImageIcon,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X
} from "lucide-react";
import "./clipboard.css";

const EMPTY_DATA = {
  items: [],
  total: 0,
  limit: 800,
  offset: 0,
  settings: { paused: false },
  monitor: { running: false, error: "", helperReady: false },
  storage: { rootDir: "", mediaDir: "", mediaBytes: 0 },
  stats: { total: 0, today: 0, text: 0, image: 0, files: 0, media: 0, mixed: 0, mediaBytes: 0, lastCapturedAt: "" }
};

const FILTERS = [
  { id: "all", label: "全部记录" },
  { id: "text", label: "文字" },
  { id: "image", label: "图片 / 截图" },
  { id: "files", label: "文件" },
  { id: "media", label: "其他媒体" },
  { id: "mixed", label: "混合内容" }
];

const KIND_META = {
  text: { label: "文字", className: "text" },
  image: { label: "图片", className: "image" },
  files: { label: "文件", className: "files" },
  media: { label: "媒体", className: "media" },
  mixed: { label: "混合", className: "mixed" }
};

async function requestJson(method, url, payload) {
  const options = { method };
  if (payload !== undefined) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(payload);
  }
  const response = await fetch(url, options);
  const body = await response.json();
  if (!body.ok) throw new Error(body.error || "请求失败");
  return body.data;
}

function formatBytes(value) {
  const bytes = Number(value || 0);
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const amount = bytes / 1024 ** index;
  return `${amount >= 100 || index === 0 ? amount.toFixed(0) : amount >= 10 ? amount.toFixed(1) : amount.toFixed(2)} ${units[index]}`;
}

function formatRelative(value) {
  if (!value) return "尚未记录";
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return "尚未记录";
  const delta = Date.now() - time;
  if (delta < 45_000) return "刚刚";
  if (delta < 3_600_000) return `${Math.max(1, Math.floor(delta / 60_000))} 分钟前`;
  if (delta < 86_400_000) return `${Math.max(1, Math.floor(delta / 3_600_000))} 小时前`;
  if (delta < 7 * 86_400_000) return `${Math.max(1, Math.floor(delta / 86_400_000))} 天前`;
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit" }).format(new Date(time));
}

function formatFullTime(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "-";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(date);
}

function kindMeta(item) {
  return KIND_META[item?.kind] || KIND_META.text;
}

function itemFamilies(item) {
  const result = [];
  if (item.text?.trim()) result.push({ label: "文字", tone: "text" });
  if (item.assets?.length) result.push({ label: `${item.assets.length} 张图片`, tone: "image" });
  if (item.files?.length) result.push({ label: `${item.files.length} 个文件`, tone: "files" });
  if (item.supportAssets?.length) result.push({ label: `${item.supportAssets.length} 份媒体`, tone: "media" });
  return result;
}

function itemIcon(item) {
  if (item.kind === "image") return <ImageIcon size={17} />;
  if (item.kind === "files") return <Files size={17} />;
  if (item.kind === "media") return <Sparkles size={17} />;
  return <FileText size={17} />;
}

function EmptyPreview() {
  return (
    <div className="clipPreviewEmpty">
      <span className="clipPreviewEmptyIcon"><Copy size={25} /></span>
      <strong>选择一条剪贴板记录</strong>
      <p>在左侧浏览文字、截图和文件，右侧会显示完整预览与本地路径。</p>
      <span className="clipPreviewHint">监听开启后，新的复制内容会自动出现在这里</span>
    </div>
  );
}

function MediaPreview({ item }) {
  const image = item.assets?.[0];
  if (image) {
    return (
      <figure className="clipImagePreview">
        <img src={image.url} alt={item.preview || "剪贴板图片"} loading="lazy" />
        <figcaption>
          <span>{image.width && image.height ? `${image.width} × ${image.height}` : "图片"}</span>
          <span>{formatBytes(image.bytes)}</span>
        </figcaption>
      </figure>
    );
  }
  return null;
}

function ClipboardWorkspace() {
  const [data, setData] = useState(EMPTY_DATA);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [refreshKey, setRefreshKey] = useState(0);
  const requestSeq = useRef(0);
  const messageTimer = useRef(null);

  const showMessage = useCallback((text, tone = "success") => {
    setMessage(text);
    setError(tone === "error" ? text : "");
    if (messageTimer.current) clearTimeout(messageTimer.current);
    messageTimer.current = setTimeout(() => {
      setMessage("");
      setError("");
    }, 3_200);
  }, []);

  const load = useCallback(async ({ silent = false } = {}) => {
    const sequence = ++requestSeq.current;
    if (!silent) setLoading(true);
    try {
      const params = new URLSearchParams({ filter, limit: "1500" });
      if (query.trim()) params.set("query", query.trim());
      const next = await requestJson("GET", `/api/clipboard/state?${params}`);
      if (sequence !== requestSeq.current) return;
      setData(next);
      setError("");
      setSelectedId((current) => next.items.some((item) => item.id === current) ? current : next.items[0]?.id || null);
      const visible = new Set(next.items.map((item) => item.id));
      setSelectedIds((current) => new Set([...current].filter((id) => visible.has(id))));
    } catch (err) {
      if (sequence === requestSeq.current) setError(err.message);
    } finally {
      if (sequence === requestSeq.current) setLoading(false);
    }
  }, [filter, query]);

  useEffect(() => {
    const timer = setTimeout(() => load(), query ? 180 : 0);
    return () => clearTimeout(timer);
  }, [load, refreshKey, query]);

  useEffect(() => {
    const timer = setInterval(() => load({ silent: true }), 2_400);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => () => {
    if (messageTimer.current) clearTimeout(messageTimer.current);
  }, []);

  const selectedItem = useMemo(
    () => data.items.find((item) => item.id === selectedId) || null,
    [data.items, selectedId]
  );
  const allVisibleSelected = data.items.length > 0 && data.items.every((item) => selectedIds.has(item.id));
  const selectedBytes = useMemo(
    () => data.items.filter((item) => selectedIds.has(item.id)).reduce((sum, item) => sum + (item.mediaBytes || 0), 0),
    [data.items, selectedIds]
  );

  async function togglePaused() {
    setBusy("pause");
    try {
      await requestJson("PATCH", "/api/clipboard/settings", { paused: !data.settings.paused });
      showMessage(data.settings.paused ? "已恢复监听剪贴板" : "已暂停监听，新复制内容不会写入");
      setRefreshKey((value) => value + 1);
    } catch (err) {
      showMessage(err.message, "error");
    } finally {
      setBusy("");
    }
  }

  async function captureNow() {
    setBusy("capture");
    try {
      const result = await requestJson("POST", "/api/clipboard/capture", {});
      showMessage(result.captured ? "已记录当前剪贴板" : "当前剪贴板已在最新记录中");
      setRefreshKey((value) => value + 1);
    } catch (err) {
      showMessage(err.message, "error");
    } finally {
      setBusy("");
    }
  }

  async function copyItem(item) {
    setBusy(`copy-${item.id}`);
    try {
      const result = await requestJson("POST", `/api/clipboard/items/${encodeURIComponent(item.id)}/copy`, {});
      const label = { text: "文字", files: "文件", image: "图片", media: "媒体" }[result.copied] || "内容";
      showMessage(`已复制${label}，可直接粘贴`);
    } catch (err) {
      showMessage(err.message, "error");
    } finally {
      setBusy("");
    }
  }

  async function deleteItem(item) {
    if (!window.confirm(`确认删除这条${kindMeta(item).label}记录及其本地媒体？`)) return;
    setBusy(`delete-${item.id}`);
    try {
      await requestJson("DELETE", `/api/clipboard/items/${encodeURIComponent(item.id)}`);
      setSelectedIds((current) => {
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
      showMessage("已删除记录");
      setRefreshKey((value) => value + 1);
    } catch (err) {
      showMessage(err.message, "error");
    } finally {
      setBusy("");
    }
  }

  async function deleteSelected() {
    const ids = [...selectedIds];
    if (!ids.length) return;
    if (!window.confirm(`确认删除选中的 ${ids.length} 条记录？关联的本地媒体也会一起清理。`)) return;
    setBusy("delete-selected");
    try {
      const result = await requestJson("POST", "/api/clipboard/items/delete", { ids });
      setSelectedIds(new Set());
      showMessage(`已删除 ${result.deleted} 条记录`);
      setRefreshKey((value) => value + 1);
    } catch (err) {
      showMessage(err.message, "error");
    } finally {
      setBusy("");
    }
  }

  async function clearMedia() {
    if (!window.confirm(`确认清除全部截图与媒体（${formatBytes(data.stats.mediaBytes)}）？文字记录会保留。`)) return;
    setBusy("clear-media");
    try {
      const result = await requestJson("DELETE", "/api/clipboard/media");
      showMessage(`已清除 ${result.cleared} 份媒体，正在读取最新状态`);
      setRefreshKey((value) => value + 1);
    } catch (err) {
      showMessage(err.message, "error");
    } finally {
      setBusy("");
    }
  }

  async function clearHistory() {
    if (!window.confirm("确认清空全部剪贴板历史与本地媒体？此操作无法撤销。")) return;
    if (!window.confirm("再次确认：所有文字、截图、文件关联和媒体索引都会删除。")) return;
    setBusy("clear-history");
    try {
      const result = await requestJson("DELETE", "/api/clipboard/history");
      setSelectedId(null);
      setSelectedIds(new Set());
      showMessage(`已清空 ${result.deleted} 条记录`);
      setRefreshKey((value) => value + 1);
    } catch (err) {
      showMessage(err.message, "error");
    } finally {
      setBusy("");
    }
  }

  async function revealItem(item) {
    setBusy(`reveal-${item.id}`);
    try {
      await requestJson("POST", `/api/clipboard/items/${encodeURIComponent(item.id)}/reveal`, {});
      showMessage("已在 Finder 中显示");
    } catch (err) {
      showMessage(err.message, "error");
    } finally {
      setBusy("");
    }
  }

  async function openOriginal(item) {
    setBusy(`open-${item.id}`);
    try {
      await requestJson("POST", `/api/clipboard/items/${encodeURIComponent(item.id)}/open`, {});
    } catch (err) {
      showMessage(err.message, "error");
    } finally {
      setBusy("");
    }
  }

  function toggleSelect(id) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    if (allVisibleSelected) {
      setSelectedIds(new Set());
      return;
    }
    setSelectedIds(new Set(data.items.map((item) => item.id)));
  }

  const stats = data.stats || EMPTY_DATA.stats;
  const meta = kindMeta(selectedItem);
  const filterCount = (id) => id === "all" ? stats.total : stats[id] || 0;

  return (
    <section className="clipboardWorkspace">
      <div className="clipboardShell">
        <aside className="clipRail">
          <div className="clipBrand">
            <span className="clipBrandGlyph"><Copy size={22} /></span>
            <div>
              <strong>我的剪贴板</strong>
              <small>Local pasteboard memory</small>
            </div>
            <span className={`clipPulse ${data.settings.paused ? "paused" : ""}`} title={data.settings.paused ? "监听已暂停" : "正在监听"} />
          </div>

          <div className="clipHeroStat">
            <span>今天记录</span>
            <strong>{stats.today}<small> 条</small></strong>
            <p>{stats.total ? `共保留 ${stats.total} 条历史` : "复制任意内容后会出现在这里"}</p>
          </div>

          <div className="clipMiniStats">
            <div><span>文字</span><strong>{stats.text}</strong></div>
            <div><span>媒体</span><strong>{formatBytes(stats.mediaBytes)}</strong></div>
          </div>

          <nav className="clipFilterNav" aria-label="剪贴板筛选">
            <span className="clipSectionLabel">浏览</span>
            {FILTERS.map((entry) => (
              <button
                type="button"
                key={entry.id}
                className={filter === entry.id ? "active" : ""}
                onClick={() => setFilter(entry.id)}
              >
                <span>{entry.label}</span>
                <small>{filterCount(entry.id)}</small>
              </button>
            ))}
          </nav>

          <div className="clipRailActions">
            <button type="button" className="clipActionPrimary" onClick={togglePaused} disabled={busy === "pause"}>
              {data.settings.paused ? <Play size={15} /> : <Pause size={15} />}
              <span>{data.settings.paused ? "恢复监听" : "暂停监听"}</span>
            </button>
            <button type="button" className="clipActionSecondary" onClick={captureNow} disabled={busy === "capture"}>
              <RefreshCw size={14} className={busy === "capture" ? "spin" : ""} />
              <span>{busy === "capture" ? "正在捕获" : "捕获当前剪贴板"}</span>
            </button>
            <button type="button" className="clipActionSecondary" onClick={clearMedia} disabled={busy === "clear-media" || !stats.mediaBytes}>
              <Trash2 size={14} />
              <span>清除媒体</span>
            </button>
            <button type="button" className="clipActionDanger" onClick={clearHistory} disabled={busy === "clear-history" || !stats.total}>
              <Trash2 size={14} />
              <span>清空历史</span>
            </button>
          </div>

          <div className="clipPrivacyNote">
            <ShieldCheck size={15} />
            <p>内容只保存在本机。截图与文档会落到应用数据目录，清除媒体不会丢失文字索引。</p>
          </div>
        </aside>

        <section className="clipListPanel">
          <div className="clipToolbar">
            <label className="clipSearch">
              <Search size={16} />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索文字、文件名或来源应用"
              />
              {query && <button type="button" onClick={() => setQuery("")} aria-label="清除搜索"><X size={14} /></button>}
            </label>
            <button type="button" className={`clipSelectAll ${allVisibleSelected ? "checked" : ""}`} onClick={toggleSelectAll}>
              <span className="clipCheckbox">{allVisibleSelected && <Check size={11} />}</span>
              <span>{allVisibleSelected ? "取消全选" : "全选"}</span>
            </button>
          </div>

          {selectedIds.size > 0 && (
            <div className="clipSelectionBar">
              <span><strong>{selectedIds.size}</strong> 条已选择{selectedBytes ? ` · ${formatBytes(selectedBytes)} 媒体` : ""}</span>
              <button type="button" className="clipBulkDelete" onClick={deleteSelected} disabled={busy === "delete-selected"}>
                <Trash2 size={13} />
                <span>{busy === "delete-selected" ? "删除中" : "删除所选"}</span>
              </button>
            </div>
          )}

          <div className="clipListMeta">
            <span>{query ? `“${query}” 的搜索结果` : FILTERS.find((entry) => entry.id === filter)?.label || "全部记录"}</span>
            <span>{data.total} 条</span>
          </div>

          <div className="clipItemList" role="list">
            {loading && !data.items.length ? (
              Array.from({ length: 5 }, (_, index) => <div className="clipSkeleton" key={index} />)
            ) : data.items.length ? (
              data.items.map((item) => {
                const itemKind = kindMeta(item);
                const families = itemFamilies(item);
                const image = item.assets?.[0];
                const checked = selectedIds.has(item.id);
                return (
                  <article
                    key={item.id}
                    role="listitem"
                    tabIndex={0}
                    className={`clipItem ${selectedId === item.id ? "active" : ""} ${checked ? "checked" : ""}`}
                    onClick={() => setSelectedId(item.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setSelectedId(item.id);
                      }
                    }}
                  >
                    <button
                      type="button"
                      className={`clipCheckbox clipItemCheckbox ${checked ? "checked" : ""}`}
                      aria-label={checked ? "取消选择" : "选择记录"}
                      aria-pressed={checked}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleSelect(item.id);
                      }}
                    >
                      {checked && <Check size={11} />}
                    </button>
                    <span className={`clipTypeGlyph ${itemKind.className}`}>{itemIcon(item)}</span>
                    <div className="clipItemCopy">
                      <div className="clipItemTopline">
                        <span className={`clipKindBadge ${itemKind.className}`}>{itemKind.label}</span>
                        <span>{formatRelative(item.capturedAt)}</span>
                        {item.sourceApp?.name && <span className="clipSource">{item.sourceApp.name}</span>}
                      </div>
                      <strong className="clipItemPreview">{item.preview || "无可见内容"}</strong>
                      <div className="clipItemFooter">
                        {families.map((family) => <span key={family.label} className={`clipFamily ${family.tone}`}>{family.label}</span>)}
                        {item.mediaBytes > 0 && <span className="clipFamily neutral">{formatBytes(item.mediaBytes)}</span>}
                      </div>
                    </div>
                    {image ? (
                      <img className="clipItemThumb" src={image.url} alt="" loading="lazy" />
                    ) : (
                      <button
                        type="button"
                        className="clipItemCopyButton"
                        onClick={(event) => {
                          event.stopPropagation();
                          copyItem(item);
                        }}
                        disabled={busy === `copy-${item.id}`}
                        aria-label="复制这条记录"
                      >
                        <Copy size={14} />
                      </button>
                    )}
                    <ChevronRight size={15} className="clipItemArrow" />
                  </article>
                );
              })
            ) : (
              <div className="clipEmptyList">
                <span><Search size={22} /></span>
                <strong>{query ? "没有匹配的剪贴板内容" : "还没有剪贴板记录"}</strong>
                <p>{query ? "换个关键词，或清除搜索条件再试。" : "开启监听后，复制文字、截图或文件就会自动记录。"}</p>
              </div>
            )}
          </div>
        </section>

        <aside className="clipPreviewPanel">
          {selectedItem ? (
            <>
              <header className="clipPreviewHeader">
                <div>
                  <span className={`clipKindBadge ${meta.className}`}>{meta.label}</span>
                  <h2>记录预览</h2>
                  <p>{formatFullTime(selectedItem.capturedAt)}{selectedItem.sourceApp?.name ? ` · ${selectedItem.sourceApp.name}` : ""}</p>
                </div>
                <button
                  type="button"
                  className="clipPrimaryAction"
                  onClick={() => copyItem(selectedItem)}
                  disabled={busy === `copy-${selectedItem.id}`}
                >
                  <Copy size={15} />
                  <span>{busy === `copy-${selectedItem.id}` ? "复制中" : "复制"}</span>
                </button>
              </header>

              <div className="clipPreviewScroll">
                <MediaPreview item={selectedItem} />

                {selectedItem.text && (
                  <section className="clipPreviewSection">
                    <div className="clipSectionTitle"><span>文字内容</span><small>{selectedItem.textLength} 字符</small></div>
                    <pre className="clipTextPreview">{selectedItem.text}</pre>
                    {selectedItem.textTruncated && <p className="clipTruncated">内容较大，界面只保留前 2,000,000 字符。</p>}
                  </section>
                )}

                {selectedItem.files?.length > 0 && (
                  <section className="clipPreviewSection">
                    <div className="clipSectionTitle"><span>关联文件</span><small>{selectedItem.files.length} 项</small></div>
                    <div className="clipFileList">
                      {selectedItem.files.map((file, index) => (
                        <button
                          type="button"
                          className="clipFileRow"
                          key={`${file.path}-${index}`}
                          onClick={() => openOriginal(selectedItem)}
                          disabled={!file.exists || file.isDirectory || busy === `open-${selectedItem.id}`}
                          title={file.exists ? "在默认应用中打开" : "原文件已不存在"}
                        >
                          <span>{file.isDirectory ? <FolderOpen size={15} /> : <FileText size={15} />}</span>
                          <span>
                            <strong>{file.name}</strong>
                            <small>{file.path}</small>
                          </span>
                          <em>{file.exists ? formatBytes(file.size) : "已移动"}</em>
                          <ExternalLink size={13} />
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {selectedItem.supportAssets?.length > 0 && (
                  <section className="clipPreviewSection">
                    <div className="clipSectionTitle"><span>媒体与富文本</span><small>路径关联</small></div>
                    <div className="clipAssetList">
                      {selectedItem.supportAssets.map((asset) => (
                        <div className="clipAssetRow" key={asset.fileName}>
                          <span className="clipAssetGlyph"><Sparkles size={14} /></span>
                          <span>
                            <strong>{asset.kind === "rich-text" ? "富文本" : asset.kind === "document" ? "PDF 文档" : asset.kind === "html" ? "HTML 内容" : "剪贴板媒体"}</strong>
                            <small>{asset.sourceType} · {formatBytes(asset.bytes)}</small>
                          </span>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {selectedItem.mediaClearedAt && !selectedItem.assets?.length && !selectedItem.supportAssets?.length && (
                  <div className="clipMediaCleared">
                    <Trash2 size={15} />
                    <span>这条记录的媒体已手动清除，文字与路径历史仍保留。</span>
                  </div>
                )}

                <details className="clipTypeDetails">
                  <summary>查看剪贴板原始类型 <span>{selectedItem.types.length}</span></summary>
                  <div>
                    {selectedItem.types.map((type, index) => (
                      <code key={`${type.type}-${index}`}>{type.type} <em>{formatBytes(type.size)}</em></code>
                    ))}
                  </div>
                </details>
              </div>

              <footer className="clipPreviewFooter">
                <button type="button" className="clipSecondaryAction" onClick={() => revealItem(selectedItem)} disabled={busy === `reveal-${selectedItem.id}`}>
                  <Eye size={14} />
                  <span>Finder 中显示</span>
                </button>
                {selectedItem.files?.some((file) => file.exists && !file.isDirectory) && (
                  <button type="button" className="clipSecondaryAction" onClick={() => openOriginal(selectedItem)} disabled={busy === `open-${selectedItem.id}`}>
                    <ExternalLink size={14} />
                    <span>打开原文件</span>
                  </button>
                )}
                <button type="button" className="clipDeleteAction" onClick={() => deleteItem(selectedItem)} disabled={busy === `delete-${selectedItem.id}`}>
                  <Trash2 size={14} />
                  <span>删除</span>
                </button>
              </footer>
            </>
          ) : (
            <EmptyPreview />
          )}
        </aside>
      </div>

      {(message || error) && (
        <div className={`clipToast ${error ? "error" : ""}`} role="status">
          {error ? <X size={15} /> : <Check size={15} />}
          <span>{error || message}</span>
        </div>
      )}

      {data.monitor.error && !error && (
        <div className="clipMonitorError">
          <Clock3 size={14} />
          <span>采集器提示：{data.monitor.error}</span>
        </div>
      )}
    </section>
  );
}

export default ClipboardWorkspace;
