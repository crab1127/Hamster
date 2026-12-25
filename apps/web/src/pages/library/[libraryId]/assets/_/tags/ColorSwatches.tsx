import { translate } from "@/i18n";
import { PRESET_COLORS } from "./tagColors";

export function ColorSwatches({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (color: string) => void;
  label: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
      {PRESET_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          aria-label={translate("颜色 {{p0}}", { p0: color })}
          aria-pressed={value.toLowerCase() === color.toLowerCase()}
          onClick={() => onChange(color)}
          className={
            "size-6 rounded-full border-2 transition-transform " +
            (value.toLowerCase() === color.toLowerCase()
              ? "scale-110 border-foreground"
              : "border-transparent hover:scale-105")
          }
          style={{ backgroundColor: color }}
        />
      ))}
      <input
        type="color"
        value={value}
        aria-label={translate("{{p0}}自定义", { p0: label })}
        onChange={(event) => onChange(event.target.value)}
        className="size-6 shrink-0 cursor-pointer rounded border border-input bg-transparent p-0"
      />
    </div>
  );
}
