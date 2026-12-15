import { translate } from "@/i18n";
import { emit } from "./bridge";
import { extractClip } from "./clip";
import {
  prepareCapture,
  restoreCapture,
  scrollForCapture,
} from "./pageCapture";
import { selectRegion } from "./region";

type RpcMsg = {
  id: string;
  op: string;
  args?: unknown;
};

type VisibilityHandler = (visible: boolean) => void;

let onVisibility: VisibilityHandler | null = null;

export function setCaptureVisibilityHandler(handler: VisibilityHandler | null) {
  onVisibility = handler;
}

async function handleRpc(msg: RpcMsg): Promise<unknown> {
  switch (msg.op) {
    case "prepare":
      return prepareCapture();
    case "scroll": {
      const top = Number((msg.args as { top?: number } | null)?.top ?? 0);
      return scrollForCapture(top);
    }
    case "restore":
      restoreCapture();
      return true;
    case "selectRegion":
      return selectRegion();
    case "setVisible": {
      const visible = Boolean(msg.args);
      onVisibility?.(visible);
      return true;
    }
    case "extractClip":
      return extractClip();
    default:
      throw new Error(translate("未知操作：{{p0}}", { p0: msg.op }));
  }
}

export function installCaptureRpc() {
  window.__HDM_CAPTURE_RPC__ = (msg: RpcMsg) => {
    void handleRpc(msg)
      .then((result) => {
        emit("capture-rpc-reply", { id: msg.id, ok: true, result });
      })
      .catch((err) => {
        emit("capture-rpc-reply", {
          id: msg.id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      });
  };
}

export function uninstallCaptureRpc() {
  delete window.__HDM_CAPTURE_RPC__;
  onVisibility = null;
}
