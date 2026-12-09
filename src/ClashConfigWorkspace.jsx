import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  FileCode2,
  Globe2,
  Info,
  Layers3,
  LockKeyhole,
  Pencil,
  Plus,
  Radio,
  RefreshCw,
  Route,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
  Zap
} from "lucide-react";
import "./clash-config.css";

const RULE_TYPES = [
  ["DOMAIN-SUFFIX", "域名后缀", "example.com"],
  ["DOMAIN", "精确域名", "api.example.com"],
  ["DOMAIN-KEYWORD", "域名关键字", "corp"],
  ["IP-CIDR", "IPv4 网段", "192.168.0.0/16"],
  ["IP-CIDR6", "IPv6 网段", "fd00::/8"],
  ["PROCESS-NAME", "进程名称", "ssh"],
  ["PROCESS-PATH", "进程路径", "/usr/bin/ssh"],
  ["DST-PORT", "目标端口", "22"]
];

const EMPTY_FORM = {
  mixedPort: 7890,
  mode: "rule",
  logLevel: "info",
  allowLan: false,
  ipv6: false,
  unifiedDelay: false,
  tcpConcurrent: true,
  externalController: "127.0.0.1:9090",
  dnsEnabled: false,
  tunEnabled: false
};

const EMPTY_RULE = { type: "DOMAIN-SUFFIX", value: "", noResolve: false };

async function request(method, path, payload) {
  const response = await fetch(path, {
    method,
    headers: payload === undefined ? undefined : { "Content-Type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload)
  });
  const body = await response.json();
  if (!body.ok) throw new Error(body.error || "请求失败");
  return body.data;
}

function stockify(whitelist = []) {
  return whitelist.map((entry, index) => ({
    ...entry,
    clientId: `${entry.type}-${entry.value}-${index}`
  }));
}

function cleanWhitelist(whitelist = []) {
  return whitelist.map(({ type, value, noResolve }) => ({ type, value, target: "DIRECT", noResolve: Boolean(noResolve) }));
}

function typeLabel(type) {
  return RULE_TYPES.find(([id]) => id === type)?.[1] || type;
}

function modeLabel(mode) {
  return { rule: "规则", global: "全局", direct: "直连" }[mode] || mode;
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand("copy");
  textarea.remove();
}

function Toggle({ checked, onChange, label, description, icon }) {
  return (
    <label className="clashToggleRow">
      <span className="clashToggleIcon">{icon}</span>
      <span className="clashToggleCopy">
        <strong>{label}</strong>
        <small>{description}</small>
      </span>
      <input type="checkbox" checked={Boolean(checked)} onChange={(event) => onChange(event.target.checked)} />
      <span className="clashSwitch" aria-hidden="true"><span /></span>
    </label>
  );
}

function StatCard({ label, value, suffix, tone = "green", icon }) {
  return (
    <div className={`clashStatCard ${tone}`}>
      <span className="clashStatIcon">{icon}</span>
      <span>
        <small>{label}</small>
        <strong>{value}<em>{suffix}</em></strong>
      </span>
    </div>
  );
}

function YamlLine({ line }) {
  if (!line) return <span> </span>;
  const comment = line.match(/^(\s*)(#.*)$/);
  if (comment) return <><span>{comment[1]}</span><span className="yamlComment">{comment[2]}</span></>;
  const key = line.match(/^(\s*)([\w-]+):(.*)$/);
  if (key) {
    return (
      <>
        <span>{key[1]}</span>
        <span className="yamlKey">{key[2]}</span>
        <span className="yamlColon">:</span>
        <span className="yamlValue">{key[3]}</span>
      </>
    );
  }
  const list = line.match(/^(\s*-\s+)(.*)$/);
  if (list) {
    const [head, ...rest] = list[2].split(",");
    return (
      <>
        <span>{list[1]}</span>
        <span className="yamlRuleType">{head}</span>
        {rest.length > 0 && <span className="yamlValue">,{rest.join(",")}</span>}
      </>
    );
  }
  return <span>{line}</span>;
}

function YAMLPreview({ value }) {
  return (
    <pre className="clashYaml">
      {String(value || "").split("\n").map((line, index) => (
        <code key={`${index}-${line}`}><span className="yamlLineNo">{String(index + 1).padStart(2, "0")}</span><YamlLine line={line} /></code>
      ))}
    </pre>
  );
}

export default function ClashConfigWorkspace() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [whitelist, setWhitelist] = useState([]);
  const [preview, setPreview] = useState(null);
  const [sampleHost, setSampleHost] = useState("www.apple.com");
  const [ruleDraft, setRuleDraft] = useState(EMPTY_RULE);
  const [editingRule, setEditingRule] = useState(-1);
  const [filter, setFilter] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(120);
  const [loading, setLoading] = useState(true);
  const [previewing, setPreviewing] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [savedSnapshot, setSavedSnapshot] = useState("");
  const previewSequence = useRef(0);

  const currentSnapshot = useMemo(() => JSON.stringify({ form, whitelist: cleanWhitelist(whitelist) }), [form, whitelist]);
  const dirty = Boolean(data) && currentSnapshot !== savedSnapshot && data.configExists;

  const filteredWhitelist = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return whitelist.map((entry, index) => ({ ...entry, index })).filter((entry) => {
      if (!query) return true;
      return `${entry.type} ${entry.value} ${typeLabel(entry.type)}`.toLowerCase().includes(query);
    });
  }, [filter, whitelist]);

  async function load(configId, { silent = false } = {}) {
    if (!silent) setLoading(true);
    setError("");
    try {
      const query = configId ? `?configId=${encodeURIComponent(configId)}` : "";
      const next = await request("GET", `/api/tools/clash${query}`);
      setData(next);
      setForm({ ...EMPTY_FORM, ...next.settings });
      const rules = stockify(next.whitelist || []);
      setWhitelist(rules);
      setFilter("");
      setVisibleLimit(120);
      setSavedSnapshot(JSON.stringify({ form: { ...EMPTY_FORM, ...next.settings }, whitelist: cleanWhitelist(rules) }));
    } catch (err) {
      setError(err.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (!data) return undefined;
    const sequence = ++previewSequence.current;
    setPreviewing(true);
    const timer = window.setTimeout(async () => {
      try {
        const next = await request("POST", "/api/tools/clash/preview", {
          configId: data.configId,
          settings: form,
          whitelist: cleanWhitelist(whitelist),
          sampleHost
        });
        if (sequence === previewSequence.current) {
          setPreview(next);
          setError("");
        }
      } catch (err) {
        if (sequence === previewSequence.current) setError(err.message);
      } finally {
        if (sequence === previewSequence.current) setPreviewing(false);
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [data?.configId, form, whitelist, sampleHost]);

  function updateForm(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
    setMessage("");
  }

  function resetDraft() {
    setRuleDraft(EMPTY_RULE);
    setEditingRule(-1);
  }

  function commitRule(event) {
    event.preventDefault();
    const value = ruleDraft.value.trim();
    if (!value) {
      setError("请填写白名单内容");
      return;
    }
    const nextRule = {
      type: ruleDraft.type,
      value,
      target: "DIRECT",
      noResolve: ["IP-CIDR", "IP-CIDR6"].includes(ruleDraft.type) && Boolean(ruleDraft.noResolve)
    };
    setWhitelist((current) => {
      const duplicate = current.findIndex((entry, index) => index !== editingRule && entry.type === nextRule.type && entry.value.toLowerCase() === nextRule.value.toLowerCase());
      if (duplicate >= 0) {
        setError("这条白名单已经存在");
        return current;
      }
      if (editingRule >= 0) return current.map((entry, index) => index === editingRule ? { ...nextRule, clientId: entry.clientId } : entry);
      return [...current, { ...nextRule, clientId: `${nextRule.type}-${nextRule.value}-${Date.now()}` }];
    });
    setError("");
    setMessage(editingRule >= 0 ? "已更新白名单，保存后写入配置" : "已添加白名单，保存后写入配置");
    resetDraft();
  }

  function editRule(entry) {
    setRuleDraft({ type: entry.type, value: entry.value, noResolve: Boolean(entry.noResolve) });
    setEditingRule(entry.index);
    setError("");
  }

  function removeRule(index) {
    setWhitelist((current) => current.filter((_entry, entryIndex) => entryIndex !== index));
    if (editingRule === index) resetDraft();
    else if (editingRule > index) setEditingRule(editingRule - 1);
    setMessage("已从白名单移除，保存后写入配置");
  }

  function addLocalRules() {
    const additions = [
      { type: "DOMAIN-SUFFIX", value: "local", target: "DIRECT", noResolve: false },
      { type: "IP-CIDR", value: "10.0.0.0/8", target: "DIRECT", noResolve: true },
      { type: "IP-CIDR", value: "172.16.0.0/12", target: "DIRECT", noResolve: true },
      { type: "IP-CIDR", value: "192.168.0.0/16", target: "DIRECT", noResolve: true },
      { type: "IP-CIDR", value: "127.0.0.0/8", target: "DIRECT", noResolve: true }
    ];
    setWhitelist((current) => {
      const keys = new Set(current.map((entry) => `${entry.type}|${entry.value.toLowerCase()}`));
      return [
        ...current,
        ...additions.filter((entry) => !keys.has(`${entry.type}|${entry.value.toLowerCase()}`)).map((entry, index) => ({ ...entry, clientId: `local-${Date.now()}-${index}` }))
      ];
    });
    setMessage("已加入局域网与本机直连规则");
  }

  async function save() {
    if (!data) return;
    if (!window.confirm(`将白名单与基础设置写入 ${data.configPath}？\n\n保存前会保留同目录备份，Clash/Mihomo 重启后生效。`)) return;
    setBusy("save");
    setError("");
    setMessage("");
    try {
      const saved = await request("POST", "/api/tools/clash/save", {
        configId: data.configId,
        settings: form,
        whitelist: cleanWhitelist(whitelist)
      });
      setData(saved);
      setForm({ ...EMPTY_FORM, ...saved.settings });
      const rules = stockify(saved.whitelist || []);
      setWhitelist(rules);
      setSavedSnapshot(JSON.stringify({ form: { ...EMPTY_FORM, ...saved.settings }, whitelist: cleanWhitelist(rules) }));
      setMessage(saved.configExists ? "配置已保存，重启 Clash/Mihomo 后生效" : "配置已创建，启动 Clash/Mihomo 后生效");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function copyPreview() {
    if (!preview?.yaml) return;
    setBusy("copy");
    try {
      await copyText(preview.yaml);
      setMessage("已复制 YAML 预览");
    } catch (err) {
      setError(`复制失败：${err.message}`);
    } finally {
      setBusy("");
    }
  }

  if (loading && !data) {
    return (
      <section className="clashWorkspace">
        <div className="clashLoading">
          <span className="clashLoadingOrb"><Radio size={22} /></span>
          <strong>正在读取 Clash / Mihomo 配置</strong>
          <small>扫描本机主配置、Clash Verge profile 与运行中的实例</small>
        </div>
      </section>
    );
  }

  if (!data) {
    return (
      <section className="clashWorkspace">
        <div className="clashErrorState">
          <CircleAlert size={24} />
          <strong>无法读取 Clash 配置</strong>
          <p>{error || "请确认本机已安装 Clash 或 Mihomo。"}</p>
          <button type="button" className="secondaryButton" onClick={() => load()}><RefreshCw size={14} /><span>重试</span></button>
        </div>
      </section>
    );
  }

  const selectedCandidate = data.candidates?.find((candidate) => candidate.id === data.configId);
  const routeTarget = preview?.route?.matched?.target || "";
  const routeTone = routeTarget === "DIRECT" ? "direct" : routeTarget === "REJECT" ? "reject" : "proxy";

  return (
    <section className="clashWorkspace">
      <div className="clashHero">
        <div className="clashHeroGlow" />
        <div className="clashHeroTop">
          <div className="clashHeroIdentity">
            <span className="clashHeroIcon"><ShieldCheck size={27} /><i /></span>
            <div>
              <span className="clashEyebrow">CLASH / MIHOMO CONTROL</span>
              <h2>白名单与路由配置</h2>
              <p>把需要直连的域名、网段与进程整理成清晰的规则，并在写入前预览最终 YAML。</p>
            </div>
          </div>
          <div className="clashHeroActions">
            <span className={`clashSourceBadge ${data.configExists ? "ready" : "creating"}`}>
              <i />
              {data.configExists ? "配置已连接" : "等待创建"}
            </span>
            <button type="button" className="clashGhostButton" onClick={() => load(data.configId)} disabled={loading}>
              <RefreshCw size={14} className={loading ? "spin" : ""} />
              <span>重新读取</span>
            </button>
          </div>
        </div>
        <div className="clashHeroPath">
          <FileCode2 size={13} />
          <code>{data.configPath}</code>
          <span>{selectedCandidate?.label || data.sourceLabel}</span>
        </div>
        <div className="clashStats">
          <StatCard label="全部规则" value={data.rules.total} suffix="条" icon={<Route size={17} />} />
          <StatCard label="直连白名单" value={whitelist.length} suffix="条" tone="mint" icon={<ShieldCheck size={17} />} />
          <StatCard label="策略组" value={data.proxyGroupCount} suffix="组" tone="blue" icon={<Layers3 size={17} />} />
          <StatCard label="配置体积" value={data.configExists ? data.configSizeLabel : "未创建"} suffix="" tone="amber" icon={<FileCode2 size={17} />} />
        </div>
      </div>

      {error && <div className="error clashFeedback" role="alert"><CircleAlert size={14} /><span>{error}</span></div>}
      {message && <div className="notice clashFeedback" role="status"><Check size={14} /><span>{message}</span></div>}

      <div className="clashLayout">
        <div className="clashEditorColumn">
          <section className="clashPanel clashSourcePanel">
            <div className="clashPanelHeading">
              <div className="clashPanelTitle">
                <span className="clashPanelGlyph"><Radio size={17} /></span>
                <div><strong>配置来源</strong><small>支持主配置、环境变量与 Clash Verge profile</small></div>
              </div>
              <span className="clashCountBadge">{data.candidates?.length || 1} 个路径</span>
            </div>
            <div className="clashSourceSelector">
              <select value={data.configId} onChange={(event) => load(event.target.value)} aria-label="选择 Clash 配置">
                {(data.candidates || []).map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.exists ? "● " : "○ "}{candidate.label} · {candidate.filePath}
                  </option>
                ))}
              </select>
              <ChevronRight size={15} />
            </div>
            <div className="clashSourceMeta">
              <span className={data.configExists ? "ok" : "missing"}>{data.configExists ? "已读取现有 YAML" : "尚未发现文件，保存时自动创建"}</span>
              <span>修订 {data.revision || "empty"}</span>
              {data.modifiedAt && <span>更新于 {new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(data.modifiedAt))}</span>}
            </div>
          </section>

          <section className="clashPanel">
            <div className="clashPanelHeading">
              <div className="clashPanelTitle">
                <span className="clashPanelGlyph slate"><SlidersHorizontal size={17} /></span>
                <div><strong>基础设置</strong><small>仅修改下方字段，代理、策略组与证书等内容原样保留</small></div>
              </div>
              <span className="clashModePill">{modeLabel(form.mode)}模式</span>
            </div>
            <div className="clashModeSelector" role="group" aria-label="Clash 模式">
              {[["rule", "规则", "按规则分流"], ["global", "全局", "全部走代理"], ["direct", "直连", "全部不代理"]].map(([id, label, description]) => (
                <button key={id} type="button" className={form.mode === id ? "active" : ""} onClick={() => updateForm("mode", id)}>
                  <span>{label}</span><small>{description}</small>
                </button>
              ))}
            </div>
            <div className="clashFieldGrid">
              <label><span>混合端口</span><input type="number" min="1" max="65535" value={form.mixedPort} onChange={(event) => updateForm("mixedPort", Number(event.target.value))} /></label>
              <label><span>日志等级</span><select value={form.logLevel} onChange={(event) => updateForm("logLevel", event.target.value)}><option value="silent">Silent</option><option value="error">Error</option><option value="warning">Warning</option><option value="info">Info</option><option value="debug">Debug</option></select></label>
              <label className="wide"><span>控制接口</span><div className="clashInputWithIcon"><LockKeyhole size={13} /><input value={form.externalController} onChange={(event) => updateForm("externalController", event.target.value)} placeholder="127.0.0.1:9090" /></div></label>
            </div>
            <div className="clashToggleGrid">
              <Toggle checked={form.allowLan} onChange={(value) => updateForm("allowLan", value)} label="局域网连接" description="允许局域网设备使用代理端口" icon={<Globe2 size={16} />} />
              <Toggle checked={form.ipv6} onChange={(value) => updateForm("ipv6", value)} label="IPv6" description="启用 IPv6 解析与路由" icon={<Zap size={16} />} />
              <Toggle checked={form.dnsEnabled} onChange={(value) => updateForm("dnsEnabled", value)} label="DNS 接管" description="保留现有 DNS 配置，只切换 enable" icon={<Radio size={16} />} />
              <Toggle checked={form.tunEnabled} onChange={(value) => updateForm("tunEnabled", value)} label="TUN 模式" description="保留现有 TUN 参数，只切换 enable" icon={<ShieldCheck size={16} />} />
            </div>
          </section>

          <section className="clashPanel clashWhitelistPanel">
            <div className="clashPanelHeading">
              <div className="clashPanelTitle">
                <span className="clashPanelGlyph mint"><ShieldCheck size={17} /></span>
                <div><strong>直连白名单</strong><small>按顺序插入 DIRECT 规则，不覆盖 MATCH 与代理规则</small></div>
              </div>
              <button type="button" className="clashMiniButton" onClick={addLocalRules}><Sparkles size={13} /><span>加入局域网</span></button>
            </div>

            <form className="clashRuleComposer" onSubmit={commitRule}>
              <label className="clashRuleType">
                <span>规则类型</span>
                <select value={ruleDraft.type} onChange={(event) => setRuleDraft((current) => ({ ...current, type: event.target.value, noResolve: false }))}>
                  {RULE_TYPES.map(([id, label]) => <option key={id} value={id}>{label} · {id}</option>)}
                </select>
              </label>
              <label className="clashRuleValue">
                <span>白名单内容</span>
                <input value={ruleDraft.value} onChange={(event) => setRuleDraft((current) => ({ ...current, value: event.target.value }))} placeholder={RULE_TYPES.find(([id]) => id === ruleDraft.type)?.[2]} />
              </label>
              {["IP-CIDR", "IP-CIDR6"].includes(ruleDraft.type) && (
                <label className="clashNoResolve"><input type="checkbox" checked={ruleDraft.noResolve} onChange={(event) => setRuleDraft((current) => ({ ...current, noResolve: event.target.checked }))} /><span>no-resolve</span></label>
              )}
              <button type="submit" className="clashAddButton">{editingRule >= 0 ? <Check size={15} /> : <Plus size={15} />}<span>{editingRule >= 0 ? "更新" : "加入白名单"}</span></button>
              {editingRule >= 0 && <button type="button" className="clashCancelEdit" onClick={resetDraft} title="取消编辑"><X size={14} /></button>}
            </form>

            <div className="clashRuleToolbar">
              <span><strong>{whitelist.length}</strong> 条 DIRECT 白名单</span>
              <label className="clashRuleSearch"><ShieldCheck size={13} /><input value={filter} onChange={(event) => { setFilter(event.target.value); setVisibleLimit(120); }} placeholder="筛选域名或类型" /></label>
            </div>
            <div className="clashRuleList">
              {filteredWhitelist.slice(0, visibleLimit).map((entry) => (
                <article className="clashRuleRow" key={entry.clientId || `${entry.type}-${entry.value}-${entry.index}`}>
                  <span className="clashRuleOrder">{String(entry.index + 1).padStart(2, "0")}</span>
                  <div className="clashRuleIdentity">
                    <div><span className="clashRuleTypeBadge">{entry.type}</span>{entry.noResolve && <span className="clashNoResolveBadge">no-resolve</span>}</div>
                    <code>{entry.value}</code>
                  </div>
                  <span className="clashDirectBadge"><span />DIRECT</span>
                  <div className="clashRuleActions">
                    <button type="button" className="iconButton" onClick={() => editRule(entry)} title="编辑" aria-label={`编辑 ${entry.value}`}><Pencil size={14} /></button>
                    <button type="button" className="iconButton danger" onClick={() => removeRule(entry.index)} title="删除" aria-label={`删除 ${entry.value}`}><Trash2 size={14} /></button>
                  </div>
                </article>
              ))}
              {!filteredWhitelist.length && (
                <div className="clashRuleEmpty">
                  <ShieldCheck size={20} />
                  <strong>{whitelist.length ? "没有匹配的白名单" : "还没有直连白名单"}</strong>
                  <span>{whitelist.length ? "换一个筛选词试试" : "添加域名或网段后，右侧会即时生成预览"}</span>
                </div>
              )}
              {filteredWhitelist.length > visibleLimit && (
                <button type="button" className="clashLoadMore" onClick={() => setVisibleLimit((current) => current + 120)}>
                  继续显示 {Math.min(120, filteredWhitelist.length - visibleLimit)} 条 · 还有 {filteredWhitelist.length - visibleLimit} 条
                </button>
              )}
            </div>
          </section>

          <div className="clashSaveBar">
            <div className="clashSaveCopy">
              <span className={dirty || !data.configExists ? "pending" : "clean"}><i /></span>
              <div><strong>{data.configExists ? (dirty ? "有尚未写入的更改" : "配置与文件一致") : "保存时会创建新的 Clash 配置"}</strong><small>备份文件：{data.configPath}.device-operate.bak</small></div>
            </div>
            <button type="button" className="primaryButton clashSaveButton" onClick={save} disabled={Boolean(busy) || (data.configExists && !dirty)}>
              {busy === "save" ? <RefreshCw size={15} className="spin" /> : <Save size={15} />}
              <span>{busy === "save" ? "写入中" : data.configExists ? "保存到配置" : "创建并保存"}</span>
            </button>
          </div>
        </div>

        <aside className="clashPreviewColumn">
          <div className="clashPreviewCard">
            <div className="clashPreviewChrome">
              <span className="clashWindowDots"><i /><i /><i /></span>
              <span>managed config preview</span>
              <button type="button" onClick={copyPreview} disabled={!preview?.yaml || Boolean(busy)} title="复制 YAML"><Copy size={14} /><span>{busy === "copy" ? "已复制" : "复制"}</span></button>
            </div>
            <div className="clashPreviewBody">
              <div className="clashPreviewHeading">
                <div><span className="clashPreviewKicker">LIVE PREVIEW</span><strong>写入内容预览</strong></div>
                <span className={`clashPreviewState ${previewing ? "working" : ""}`}>{previewing ? "计算中" : "已同步"}</span>
              </div>
              <div className="clashPreviewMetrics">
                <span><small>规则总数</small><strong>{preview?.rules?.total ?? data.rules.total}</strong></span>
                <span><small>白名单</small><strong>{preview?.whitelistCount ?? whitelist.length}</strong></span>
                <span><small>新增</small><strong className="added">+{preview?.addedCount ?? 0}</strong></span>
                <span><small>移除</small><strong className="removed">-{preview?.removedCount ?? 0}</strong></span>
              </div>
              <div className="clashRouteTester">
                <div className="clashRouteTesterTitle"><Route size={14} /><strong>命中测试</strong><span>按当前规则顺序模拟</span></div>
                <label><Globe2 size={14} /><input value={sampleHost} onChange={(event) => setSampleHost(event.target.value)} placeholder="输入域名或 IP" /></label>
                <div className={`clashRouteResult ${routeTone}`}>
                  <span className="clashRouteInput">{preview?.route?.host || "等待输入"}</span>
                  <ArrowRight size={14} />
                  {preview?.route?.matched ? (
                    <span className="clashRouteMatch"><strong>{preview.route.matched.type}</strong><code>{preview.route.matched.value}</code></span>
                  ) : <span className="clashRouteMatch muted">未命中</span>}
                  <span className="clashRouteTarget">{preview?.route?.matched?.target || "—"}</span>
                </div>
                <p>{preview?.route?.reason || "输入一个域名，预览最终命中的规则与出口策略。"}{preview?.route?.skipped ? ` · ${preview.route.skipped} 条复杂规则未参与本地模拟` : ""}</p>
              </div>
              <div className="clashYamlShell">
                <div className="clashYamlTitle"><FileCode2 size={14} /><span>YAML · 可管理字段</span><em>{previewing ? "updating" : "clean"}</em></div>
                <YAMLPreview value={preview?.yaml || data.preview} />
              </div>
              <div className="clashPreviewNote">
                <Info size={14} />
                <span>预览只包含可管理字段，不会把代理节点密钥发送到界面。保存时会合并回原 YAML。</span>
              </div>
            </div>
          </div>
          <div className="clashTipsCard">
            <span className="clashTipsIcon"><Sparkles size={16} /></span>
            <div><strong>白名单怎么写</strong><p><code>DOMAIN-SUFFIX</code> 匹配整个域名后缀，<code>IP-CIDR</code> 适合内网网段。规则越具体越靠前，<code>MATCH</code> 保持原样。</p></div>
          </div>
        </aside>
      </div>
    </section>
  );
}
