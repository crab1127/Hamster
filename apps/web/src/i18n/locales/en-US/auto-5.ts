import type { ResourceNode } from "@hdm/i18n";

/** 采集页右栏：播放列表订阅与直播间监听。 */
const part: ResourceNode = {
  "采集": "Collect",
  "播放列表订阅": "Playlist subscriptions",
  "直播间列表": "Live rooms",
  "采集导航": "Collect navigation",
  "采集与监听": "Collect & watch",
  "刷新列表": "Refresh list",
  "选项": "Options",
  "清晰度": "Quality",
  "检查间隔（秒）": "Check interval (s)",
  "检查间隔需为不小于 60 的整数秒": "Interval must be a whole number of seconds ≥ 60",
  "粘贴直播间链接，开播后自动录制":
    "Paste a live room URL; records automatically when streaming starts",
  "粘贴播放列表 / 频道 / UP 主空间链接":
    "Paste a playlist / channel / creator space URL",
  "直播间链接": "Live room URL",
  "播放列表链接": "Playlist URL",
  "添加订阅": "Add subscription",
  "添加并检查中…": "Adding and checking…",
  "已添加订阅": "Subscription added",
  "正在后台检查，结果会显示在列表中":
    "Checking in the background; results will appear in the list",
  "已删除订阅": "Subscription deleted",
  "立即检查": "Check now",
  "检查中…": "Checking…",
  "检查完成": "Check complete",
  "检查失败": "Check failed",
  "直播间正在直播，已开始录制": "Live room is streaming; recording started",
  "直播间正在录制": "Live room is recording",
  "直播间正在直播": "Live room is streaming",
  "已停录": "Recording stopped",
  "待录制": "Waiting to record",
  "启用订阅": "Enable subscription",
  "删除订阅": "Delete subscription",
  "确认删除": "Confirm delete",
  "删除中…": "Deleting…",
  "每 {{p0}} 检查": "Checks every {{p0}}",
  "{{p0}} 小时": "{{p0}} h",
  "{{p0}} 分钟": "{{p0}} min",
  "尚未检查": "Not checked yet",
  "上次检查 {{p0}}": "Last checked {{p0}}",
  "连续失败 {{p0}} 次": "{{p0}} consecutive failures",
  "已发现 {{p0}}": "{{p0}} found",
  "已入队 {{p0}}": "{{p0}} queued",
  "失败 {{p0}}": "{{p0}} failed",
  "未开播": "Offline",
  "场次 {{p0}}": "{{p0}} sessions",
  "查看场次": "View sessions",
  "收起场次": "Hide sessions",
  "暂无场次记录": "No sessions yet",
  "录制中": "Recording",
  "已结束": "Ended",
  "还没有直播间": "No live rooms yet",
  "粘贴直播间链接添加订阅，开播后自动开始录制":
    "Paste a live room URL to subscribe; recording starts automatically when it goes live",
  "还没有播放列表订阅": "No playlist subscriptions yet",
  "粘贴播放列表链接添加订阅，有新内容会自动下载":
    "Paste a playlist URL to subscribe; new items download automatically",
  "解析到直播间「{{p0}}」": "Resolved live room \"{{p0}}\"",
  "解析到直播间「{{p0}}」，确认画质后开始录制":
    "Resolved live room \"{{p0}}\". Confirm quality, then start recording.",
  "这条直播格式没有拉流地址，请重新解析后再录制":
    "This live format has no stream URL. Resolve again before recording.",
  "开始录制": "Start recording",
  "开始录制中…": "Starting recording…",
  "已开始录制": "Recording started",
  "开始录制失败": "Failed to start recording",
  "重新开始": "Restart",
  "重新开始录制": "Restart recording",
  "已加入直播录制": "Added to live recording",
  "直链/种子走 aria2 · 图集走 gallery-dl · 直播走 ffmpeg 录制；单视频建议优先用浏览器嗅探直链":
    "Direct links/torrents use aria2 · galleries use gallery-dl · live uses ffmpeg recording; for single videos, prefer a browser-sniffed direct link",
  // 设置页：订阅检查间隔
  "订阅检查间隔": "Subscription check intervals",
  "添加订阅未单独填写间隔时使用的默认值（分钟）。修改只影响之后新增的订阅，已有订阅保留各自间隔。":
    "Default interval (minutes) used when adding a subscription without a custom interval. Changes apply to new subscriptions only; existing ones keep their own intervals.",
  "直播间": "Live room",
  "播放列表检查间隔（分钟）": "Playlist check interval (minutes)",
  "直播间检查间隔（分钟）": "Live room check interval (minutes)",
  "分钟（默认 60）": "min (default 60)",
  "分钟（默认 5）": "min (default 5)",
  "播放列表检查间隔无效": "Invalid playlist check interval",
  "请输入 1 到 10080 之间的整数分钟":
    "Enter a whole number of minutes from 1 to 10080",
  "直播间检查间隔无效": "Invalid live room check interval",
  "请输入 1 到 1440 之间的整数分钟":
    "Enter a whole number of minutes from 1 to 1440",
  "订阅检查间隔已更新": "Subscription check intervals updated",
  "之后新添加的订阅按新间隔检查；已有订阅保留各自设置的间隔":
    "New subscriptions will use the new intervals; existing subscriptions keep their configured intervals",
  // 直播间录制优先级
  "优先级": "Priority",
  "录制优先级": "Recording priority",
  "任务按优先级从高到低领取并发空位，不抢占正在录制的任务":
    "Tasks claim free concurrency slots by priority (high to low); running recordings are never preempted",
  "优先级需为 {{p0}} 到 {{p1}} 之间的整数":
    "Priority must be an integer between {{p0}} and {{p1}}",
  "优先级已更新": "Priority updated",
  "优先级更新失败": "Failed to update priority",
  "停止": "Stop",
  "停止录制": "Stop recording",
  "取消「{{p0}}」？已录内容将被丢弃。":
    "Cancel \"{{p0}}\"? Recorded footage will be discarded.",
  // 监控目录：父吸收子 / 已被覆盖的幂等提示
  "已自动升级为父目录": "Upgraded to parent folder",
  "已自动替换 {{p0}} 个子目录：{{p1}}":
    "Automatically replaced {{p0}} child folder(s) with {{p1}}",
  "已在监控范围内": "Already within a watched folder",
  "由「{{p0}}」覆盖，无需重复添加":
    "Covered by \"{{p0}}\"; no need to add again",
  "已自动用父目录替换 {{p0}} 个子目录；watcher 会持续跟踪，存量文件请到库内扫描一次":
    "Replaced {{p0}} child folder(s) with their parent; watcher will track changes, and existing files need one scan in the library",
  // 图标布局与右侧批量操作面板
  "图标大小": "Icon size",
  "小": "Small",
  "大": "Large",
  "多选 · 在右侧面板批量操作": "Multi-select · bulk actions in the right panel",
  "其他操作": "More actions",
  // 标签管理多选与右侧编辑
  "Ctrl 点击或框选多选": "Ctrl-click or drag to multi-select",
  "单击在右侧编辑；双击查看该标签下的全部素材；Ctrl 点击或框选多选":
    "Click to edit in the right panel, double-click to view assets, Ctrl-click or drag to multi-select",
  "单击标签在右侧编辑，Ctrl 点击或框选多选后批量操作；双击跳转筛选。":
    "Click a tag to edit it in the right panel; Ctrl-click or drag to multi-select for bulk actions; double-click to filter assets.",
  "标签已保存": "Tag saved",
};

export default part;
