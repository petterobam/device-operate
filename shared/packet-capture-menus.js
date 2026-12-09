// Wireshark's top-level menus, used as the product contract for the integrated
// packet-capture workspace. Labels and order are kept in sync with
// refs/wireshark/ui/qt/wireshark_main_window.ui. No Wireshark source code is
// copied into the application; the local refs checkout is development-only.
//
// `feature` maps a menu action to a capability implemented by
// server/packet-capture.js. Actions without a feature remain visible so the
// menu is complete, and the UI explains when a specialist item is not yet
// implemented by the built-in analyzer.

const separator = Object.freeze({ type: "separator" });
const submenu = (label) => Object.freeze({ type: "submenu", label });
const action = (label, feature = null) => Object.freeze({ type: "action", label, feature });

const menus = [
  {
    id: "file",
    label: "文件",
    sourceLabel: "File",
    description: "打开、合并、保存、导入导出抓包文件，并管理最近会话。",
    actions: [
      action("Open", "open"),
      submenu("Open Recent"),
      action("Merge…", "merge"),
      action("Import from Hex Dump…", "import-hex"),
      action("Close", "close"),
      separator,
      action("Save", "save"),
      action("Save As…", "save-as"),
      separator,
      submenu("File Set"),
      separator,
      action("Export Specified Packets…", "export-packets"),
      submenu("Export Packet Dissections"),
      action("Export Packet Bytes…", "export-bytes"),
      action("Export PDUs to File…", "export-pdus"),
      action("Strip Headers…", "strip-headers"),
      action("Export TLS Session Keys…", "export-tls-keys"),
      submenu("Export Objects"),
      separator,
      action("Print…", "print"),
      separator,
      action("Quit", "quit")
    ]
  },
  {
    id: "edit",
    label: "编辑",
    sourceLabel: "Edit",
    description: "查找数据包、标记、忽略、时间参考、注释与配置。",
    actions: [
      submenu("Copy"),
      action("Find Packet…", "find"),
      action("Find Next", "find-next"),
      action("Find Previous", "find-previous"),
      separator,
      action("Mark/Unmark Selected", "mark"),
      action("Mark All Displayed", "mark-all"),
      action("Unmark All Displayed", "unmark-all"),
      action("Next Mark", "next-mark"),
      action("Previous Mark", "previous-mark"),
      separator,
      action("Ignore/Unignore Selected", "ignore"),
      action("Ignore All Displayed", "ignore-all"),
      action("Unignore All Displayed", "unignore-all"),
      separator,
      action("Set/Unset Time Reference", "set-time-reference"),
      action("Unset All Time References", "clear-time-references"),
      action("Next Time Reference", "next-time-reference"),
      action("Previous Time Reference", "previous-time-reference"),
      separator,
      action("Time Shift…", "time-shift"),
      separator,
      submenu("Packet Comments"),
      action("Delete All Packet Comments", "clear-comments"),
      separator,
      action("Inject TLS Secrets", "inject-tls-secrets"),
      action("Inject ESP Secrets", "inject-esp-secrets"),
      action("Discard All Secrets", "discard-secrets"),
      separator,
      action("Configuration Profiles…", "profiles"),
      action("Preferences…", "preferences")
    ]
  },
  {
    id: "view",
    label: "视图",
    sourceLabel: "View",
    description: "控制数据包列表、详情、字节、时间显示、列宽与着色。",
    actions: [
      action("Main Toolbar", "toggle-main-toolbar"),
      action("Filter Toolbar", "toggle-filter-toolbar"),
      action("Wireless Toolbar", "toggle-wireless-toolbar"),
      submenu("Interface Toolbars"),
      submenu("Additional Toolbars"),
      action("Status Bar", "toggle-status-bar"),
      separator,
      action("Full Screen", "full-screen"),
      separator,
      action("Packet List", "toggle-packet-list"),
      action("Packet Details", "toggle-packet-details"),
      action("Packet Bytes", "toggle-packet-bytes"),
      action("Packet Diagram", "toggle-packet-diagram"),
      separator,
      submenu("Time Display Format"),
      submenu("Name Resolution"),
      separator,
      submenu("Zoom"),
      separator,
      action("Expand Subtrees", "expand-subtrees"),
      action("Collapse Subtrees", "collapse-subtrees"),
      action("Expand All", "expand-all"),
      action("Collapse All", "collapse-all"),
      separator,
      action("Colorize Packet List", "colorize-list"),
      action("Coloring Rules…", "coloring-rules"),
      submenu("Colorize Conversation"),
      action("Tagging Rules…", "tagging-rules"),
      action("Aggregate Packets", "aggregate-packets"),
      action("Pin Selected Rows", "pin-rows"),
      action("Unpin All Rows", "unpin-rows"),
      separator,
      action("Reset Layout", "reset-layout"),
      action("Resize Columns", "resize-columns"),
      separator,
      submenu("Internals"),
      separator,
      action("Show Packet in New Window", "packet-new-window"),
      action("Redissect Packets", "redissect"),
      action("Reload as File Format/Capture", "reload-format"),
      action("Reload", "reload")
    ]
  },
  {
    id: "go",
    label: "跳转",
    sourceLabel: "Go",
    description: "在数据包、会话与浏览历史之间快速导航。",
    actions: [
      action("Go to Packet…", "go-to-packet"),
      action("Go to Linked Packet", "go-linked"),
      separator,
      action("Next Packet", "next-packet"),
      action("Previous Packet", "previous-packet"),
      action("First Packet", "first-packet"),
      action("Last Packet", "last-packet"),
      action("Next Packet in Conversation", "next-conversation"),
      action("Previous Packet in Conversation", "previous-conversation"),
      action("First Packet in Conversation", "first-conversation"),
      action("Last Packet in Conversation", "last-conversation"),
      action("Next Packet In History", "next-history"),
      action("Previous Packet In History", "previous-history"),
      separator,
      action("Auto Scroll in Live Capture", "auto-scroll")
    ]
  },
  {
    id: "capture",
    label: "捕获",
    sourceLabel: "Capture",
    description: "选择接口、捕获过滤器、开始/停止/重启实时抓包。",
    actions: [
      action("Options…", "capture-options"),
      action("Start", "capture-start"),
      action("Stop", "capture-stop"),
      action("Restart", "capture-restart"),
      action("Capture Filters…", "capture-filters"),
      action("Refresh Interfaces", "refresh-interfaces")
    ]
  },
  {
    id: "analyze",
    label: "分析",
    sourceLabel: "Analyze",
    description: "显示过滤器、协议解析、跟随流、专家信息与包字节。",
    actions: [
      action("Display Filters…", "display-filters"),
      action("Display Filter Macros…", "display-filter-macros"),
      action("Display Filter Expression…", "display-filter-expression"),
      separator,
      action("Apply as Column", "apply-as-column"),
      submenu("Apply as Filter"),
      submenu("Prepare as Filter"),
      submenu("Conversation Filter"),
      separator,
      action("Enabled Protocols…", "protocols"),
      action("Decode As…", "decode-as"),
      action("Reload Lua Plugins", "reload-lua"),
      separator,
      submenu("SCTP"),
      submenu("Follow"),
      separator,
      action("Show Packet Bytes…", "packet-bytes"),
      action("Expert Information", "expert")
    ]
  },
  {
    id: "statistics",
    label: "统计",
    sourceLabel: "Statistics",
    description: "协议层级、会话、端点、包长、I/O、DNS/HTTP 与业务统计。",
    actions: [
      action("Capture File Properties", "properties"),
      action("Resolved Addresses", "resolved-addresses"),
      action("Protocol Hierarchy", "protocol-hierarchy"),
      action("Conversations", "conversations"),
      action("Endpoints", "endpoints"),
      action("Packet Lengths", "packet-lengths"),
      action("I/O Graphs", "io-graph"),
      action("Plots", "plots"),
      submenu("Service Response Time"),
      action("Distribution", "distribution"),
      separator,
      submenu("29West"),
      action("ANCP", "stats-ancp"),
      submenu("BACnet"),
      action("Collectd", "stats-collectd"),
      submenu("DNS"),
      action("Flow Graph", "flow-graph"),
      action("HART-IP", "stats-hartip"),
      action("HPFEEDS", "stats-hpfeeds"),
      submenu("HTTP"),
      action("HTTP2", "stats-http2"),
      action("Sametime", "stats-sametime"),
      submenu("TCP Stream Graphs"),
      action("UDP Multicast Streams", "udp-multicast"),
      submenu("Reliable Server Pooling (RSerPool)"),
      submenu("SOME/IP"),
      submenu("DTN")
    ]
  },
  {
    id: "telephony",
    label: "电话",
    sourceLabel: "Telephony",
    description: "VoIP、RTP/RTSP、GSM/UMTS/LTE 与信令业务分析。",
    actions: [
      action("VoIP Calls", "voip-calls"),
      submenu("ANSI"),
      submenu("GSM"),
      action("IAX2 Stream Analysis", "iax2"),
      action("ISUP Messages", "isup"),
      submenu("3GPP Uu"),
      submenu("MTP3"),
      submenu("Osmux"),
      submenu("RTP"),
      submenu("RTSP"),
      submenu("SCTP"),
      action("SMPP Operations", "smpp"),
      action("UCP Messages", "ucp"),
      action("F1AP", "f1ap"),
      action("NGAP", "ngap"),
      action("E2AP", "e2ap")
    ]
  },
  {
    id: "wireless",
    label: "无线",
    sourceLabel: "Wireless",
    description: "蓝牙设备与 HCI、WLAN 流量和无线统计。",
    actions: [
      action("Bluetooth ATT Server Attributes", "bt-att"),
      action("Bluetooth Devices", "bt-devices"),
      action("Bluetooth HCI Summary", "bt-hci"),
      separator,
      action("WLAN Traffic", "wlan-traffic")
    ]
  },
  {
    id: "tools",
    label: "工具",
    sourceLabel: "Tools",
    description: "凭据、MAC 地址块、防火墙 ACL 与 TLS Keylog 辅助工具。",
    actions: [
      action("Firewall ACL Rules", "firewall-acl"),
      action("Credentials", "credentials"),
      action("MAC Address Blocks", "mac-blocks"),
      action("TLS Keylog Launcher", "tls-keylog")
    ]
  },
  {
    id: "help",
    label: "帮助",
    sourceLabel: "Help",
    description: "协议与抓包参考文档、手册、示例抓包和版本信息。",
    actions: [
      action("User's Guide", "help-guide"),
      submenu("Manual pages"),
      separator,
      action("Website", "help-website"),
      action("FAQs", "help-faq"),
      action("Discord", "help-discord"),
      action("Ask (Q&A)", "help-ask"),
      action("Downloads", "help-downloads"),
      action("Wiki", "help-wiki"),
      action("Sample Captures", "help-samples"),
      action("Release Notes", "help-release-notes"),
      separator,
      action("About Packet Capture"),
      separator,
      action("Check for Updates…", "help-updates")
    ]
  }
];

export const PACKET_CAPTURE_MENUS = Object.freeze(
  menus.map((menu) => Object.freeze({
    ...menu,
    actions: Object.freeze(menu.actions.map((item) => Object.freeze({ ...item })))
  }))
);

export const PACKET_CAPTURE_MENU_IDS = Object.freeze(PACKET_CAPTURE_MENUS.map((menu) => menu.id));
export const PACKET_CAPTURE_MENU_BY_ID = Object.freeze(
  Object.fromEntries(PACKET_CAPTURE_MENUS.map((menu) => [menu.id, menu]))
);

export const PACKET_CAPTURE_HELP_LINKS = Object.freeze({
  "help-guide": "https://www.wireshark.org/docs/wsug_html_chunked/",
  "help-website": "https://www.wireshark.org/",
  "help-faq": "https://www.wireshark.org/faq.html",
  "help-discord": "https://www.wireshark.org/discord.html",
  "help-ask": "https://ask.wireshark.org/",
  "help-downloads": "https://www.wireshark.org/download.html",
  "help-wiki": "https://gitlab.com/wireshark/wireshark/-/wikis/home",
  "help-samples": "https://wiki.wireshark.org/SampleCaptures",
  "help-release-notes": "https://www.wireshark.org/docs/relnotes/",
  "help-updates": "https://www.wireshark.org/download.html"
});
