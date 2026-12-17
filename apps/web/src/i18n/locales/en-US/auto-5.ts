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
  // 左栏解析直播间 → 自动同步到直播间列表
  "解析到直播间「{{p0}}」": "Resolved live room \"{{p0}}\"",
  "正在同步加入直播间列表并检查开播状态…":
    "Adding to live rooms and checking stream status…",
  "已加入直播间列表并自动开始录制":
    "Added to live rooms; recording started automatically",
  "已加入直播间列表，开播后会自动录制":
    "Added to live rooms; recording starts automatically when streaming begins",
  "同步加入直播间列表失败：{{p0}}": "Failed to add to live rooms: {{p0}}",
  "重试同步": "Retry sync",
  "已加入直播间列表，自动录制已开始": "Added to live rooms; recording started",
  "已加入直播间列表，开播后自动录制":
    "Added to live rooms; recording starts when streaming begins",
  "直播间已加入列表，将自动录制":
    "This live room is already in the list and will record automatically",
  "缺少直播间链接": "Missing live room URL",
};

export default part;
