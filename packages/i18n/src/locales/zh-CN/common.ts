import type { ResourceNode } from "../../core";

const common: ResourceNode = {
  action: {
    save: "保存",
    cancel: "取消",
    confirm: "确定",
    delete: "删除",
    close: "关闭",
    retry: "重试",
    refresh: "刷新",
    reload: "重新加载",
    clear: "清除",
    reset: "重置",
    search: "搜索",
    copy: "复制",
    more: "更多",
  },
  state: {
    loading: "加载中…",
    unknownError: "未知错误",
  },
  language: {
    label: "语言",
    hint: "界面显示语言，切换后立即生效。",
  },
  server: {
    connected: "服务端已连接",
    disconnected: "服务端未连接",
    checking: "正在检测服务端",
    connecting: "连接服务端…",
    version: "服务端 v{{version}}",
  },
};

export default common;
