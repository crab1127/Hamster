//! 向后兼容：实现已上移到通用 fluidGrid 模块，这里统一再导出。
//! 旧的规则网格模式（columns/cardHeight/rowCount/idAt）仍受支持，AssetGrid 无需改动。

export {
  useMarqueeSelection,
  type MarqueeRect,
  type MarqueeItemRect,
  type MarqueeOptions,
  type MarqueeResult,
} from "@/components/fluidGrid/useMarqueeSelection";
