import { translate } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { cx } from "./cx";

export interface RenameInputProps {
  /** 进入编辑时的初始名称；用于判断「没改动就直接取消」。 */
  initialValue: string;
  placeholder?: string;
  /** 提交新名称（已 trim，非空且与初始值不同）。 */
  onCommit: (value: string) => void;
  onCancel: () => void;
}

/**
 * 行内名称输入：挂载即聚焦全选，Enter 提交、Esc 取消、失焦提交。
 * 新建与重命名共用，保证两种场景的手感一致（图 3 的文件管理器行为）。
 */
export function RenameInput({ initialValue, placeholder, onCommit, onCancel }: RenameInputProps) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  /** Esc / 提交后置位，避免随后的 blur 再提交一次。 */
  const settledRef = useRef(false);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) {
      return;
    }
    input.focus();
    input.select();
  }, []);

  const settle = (commit: boolean) => {
    if (settledRef.current) {
      return;
    }
    settledRef.current = true;
    const name = value.trim();
    if (!commit || !name || name === initialValue.trim()) {
      onCancel();
      return;
    }
    onCommit(name);
  };

  return (
    <input
      ref={inputRef}
      value={value}
      placeholder={placeholder}
      aria-label={placeholder ?? translate("名称")}
      spellCheck={false}
      onChange={(event) => setValue(event.target.value)}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") {
          event.preventDefault();
          settle(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          settle(false);
        }
      }}
      onBlur={() => settle(true)}
      className={cx(
        "h-6 w-full min-w-0 rounded-[5px] border border-primary/60 bg-background px-1",
        "text-[13px] text-foreground ring-2 ring-primary/15 outline-none",
      )}
    />
  );
}
