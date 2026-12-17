import type { ResourceNode } from "@hdm/i18n";
import part1 from "./auto-1";
import part2 from "./auto-2";
import part3 from "./auto-3";
import part4 from "./auto-4";
import part5 from "./auto-5";

/** 中文原文 → 英文的自动整理词典（由 translate() 使用）。 */
const auto: ResourceNode = {
  ...part1,
  ...part2,
  ...part3,
  ...part4,
  ...part5,
};

export default auto;
