/** 版本号比较：与服务端 `is_newer_version` 同一套规则（按 `.` 切段数值比较，缺位按 0）。 */
export function isNewerVersion(candidate: string, current: string): boolean {
  const parse = (raw: string) => {
    const match = raw.match(/^[0-9.]+/);
    return (match?.[0] ?? raw)
      .split(".")
      .map((part) => Number.parseInt(part, 10) || 0);
  };
  const left = parse(candidate);
  const right = parse(current);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    if (a !== b) {
      return a > b;
    }
  }
  return false;
}
