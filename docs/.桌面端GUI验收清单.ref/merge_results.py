"""合并整轮回归与补充复核结果，修正脚本判定误写，产出最终验收证据。"""
import json
from pathlib import Path

BASE = Path("C:/Users/crab1/AppData/Local/Temp/mf-demo")
main = json.loads((BASE / "verify-07-result.json").read_text(encoding="utf-8"))
extra = json.loads((BASE / "verify-remaining-result.json").read_text(encoding="utf-8"))

results = list(main["results"])
by_id = {r["id"]: r for r in results}
for item in extra:
    if item["id"] == "2.2.4":
        # 页面显示“没有符合条件的素材”即通过，count 本就不是数字
        detail = item["detail"]
        item = dict(item)
        item["status"] = "PASS" if detail.get("noResult") and "没有符合条件" in detail.get("count", "") else "FAIL"
    by_id[item["id"]] = item

final = {
    "generatedAt": main["generatedAt"],
    "source": {
        "server": "127.0.0.1:3101 (D:/tmp-target/debug/server.exe, 最新编译)",
        "web": "apps/web/dist (VITE_API_BASE_URL=http://127.0.0.1:3101)",
        "data": "C:/Users/crab1/AppData/Local/Temp/mf-demo/data (236 条素材)",
        "method": "headless Chrome + CDP 真实点击",
    },
    "results": [by_id[k] for k in sorted(by_id, key=lambda x: [int(p) if p.isdigit() else p for p in x.split(".")])],
    "jsErrors": main.get("jsErrors", []),
}
out = BASE / "verify-final.json"
out.write_text(json.dumps(final, ensure_ascii=False, indent=2), encoding="utf-8")
passed = sum(1 for r in final["results"] if r["status"] == "PASS")
print(f"final: {passed}/{len(final['results'])} PASS -> {out}")
