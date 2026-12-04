"""把 docs/桌面端GUI验收清单.md 的条目生成为可逐条勾选的 Excel。"""

try:
    import openpyxl
except ImportError:
    import subprocess
    import sys

    subprocess.check_call([sys.executable, "-m", "pip", "install", "--quiet", "openpyxl>=3.1.0"])
    import openpyxl

from openpyxl import Workbook
from openpyxl.formatting.rule import CellIsRule, FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.datavalidation import DataValidation

OUTPUT = r"D:\wp\hdm-assets\docs\桌面端GUI验收清单.xlsx"


def xl_color(css_hex: str) -> str:
    value = css_hex.removeprefix("#").upper()
    if len(value) != 6:
        raise ValueError(f"Expected #RRGGBB, got: {css_hex}")
    return "FF" + value


XL_HEADER = xl_color("#70AD47")
XL_HEADER_TEXT = xl_color("#FFFFFF")
XL_LIGHT = xl_color("#E2EFDA")
XL_ACCENT = xl_color("#548235")
XL_BORDER = xl_color("#BFBFBF")
XL_TEXT = xl_color("#1A1A1A")
XL_PASSED_BG = xl_color("#C6EFCE")
XL_PASSED_FG = xl_color("#006100")
XL_FAILED_BG = xl_color("#FFC7CE")
XL_FAILED_FG = xl_color("#9C0006")
XL_BLOCK_BG = xl_color("#FFEB9C")
XL_BLOCK_FG = xl_color("#9C6500")

THIN = Side(style="thin", color=XL_BORDER)
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
HEADER_FONT = Font(bold=True, color=XL_HEADER_TEXT)
HEADER_FILL = PatternFill("solid", fgColor=XL_HEADER)
LIGHT_FILL = PatternFill("solid", fgColor=XL_LIGHT)
WRAP_TOP = Alignment(wrap_text=True, vertical="top")
CENTER = Alignment(horizontal="center", vertical="center", wrap_text=True)

G_PREP = "准备"
G_11 = "06 · 1.1 启动与服务端状态"
G_12 = "06 · 1.2 原生对话框"
G_13 = "06 · 1.3 扫描与进度"
G_14 = "06 · 1.4 托盘"
G_15 = "06 · 1.5 通知与定位文件"
G_16 = "06 · 1.6 退出"
G_21 = "07 · 2.1 布局与路由"
G_22 = "07 · 2.2 网格与缩略图"
G_23 = "07 · 2.3 搜索与筛选"
G_24 = "07 · 2.4 智能集合"
G_25 = "07 · 2.5 批量操作与详情"
G_26 = "07 · 2.6 实时更新"
G_27 = "07 · 2.7 桌面/浏览器差异"

GROUPS = [
    G_PREP, G_11, G_12, G_13, G_14, G_15, G_16,
    G_21, G_22, G_23, G_24, G_25, G_26, G_27,
]

# (编号, 分组, 操作, 预期结果)
ITEMS = [
    ("0.1", G_PREP, "构建产物是最新的", "端到端验收前跑过 cargo build -p server，不是只跑 cargo test / clippy（它们不刷新 server.exe）"),
    ("0.2", G_PREP, "启动应用", "pnpm dev:desktop；若 desktop.exe 正被用户实例占用，先重启应用，否则测的是旧二进制"),
    ("0.3", G_PREP, "避开本机两个坑", "cargo tauri dev 常驻会锁 target/debug/.cargo-build-lock，编译/测试用 CARGO_TARGET_DIR=D:/tmp-target；验收地址写 127.0.0.1，不用 localhost"),
    ("0.4", G_PREP, "准备测试数据与起点", "准备含图片/视频/音频及子目录的目录、一个已加入 watch_roots 的目录；记录当前素材总数 N"),

    ("1.1.1", G_11, "启动应用", "窗口正常打开、不是白屏；侧栏底部显示绿点和 v<版本号>（服务端健康）"),
    ("1.1.2", G_11, "停掉 server 再刷新窗口", "侧栏底部显示红字“服务端未连接”，而非空白或白屏；重启 server 后恢复"),

    ("1.2.1", G_12, "点工具条“添加文件”", "弹出原生文件选择框，可多选文件"),
    ("1.2.2", G_12, "在对话框点取消", "对话框关闭，界面无报错、无 toast、不发起扫描"),
    ("1.2.3", G_12, "点“添加文件夹”", "弹出原生目录选择框（不是浏览器上传控件）"),
    ("1.2.4", G_12, "同一目录连续选两次", "路径被去重，只扫描一次（不扫两遍）"),
    ("1.2.5", G_12, "在浏览器里打开同一页面", "“添加文件 / 添加文件夹”按钮禁用，旁注“文件选择仅在桌面端可用”"),

    ("1.3.1", G_13, "选一个测试目录", "出现“已选择 N 项”，右下角浮层显示“正在扫描”+ 进度条 + scanned/total（约 1s 刷新）"),
    ("1.3.2", G_13, "扫描中点浮层“取消”", "浮层变为“扫描已取消”，不弹错误；再次添加仍可正常发起"),
    ("1.3.3", G_13, "让扫描正常完成", "浮层显示“扫描完成，处理 N 个文件”，网格自动刷新、条数增加；约 4s 后自动收起"),
    ("1.3.4", G_13, "让扫描失败（如无权限目录）", "浮层保留错误文案并标红，不自动收起，可手动“关闭”"),
    ("1.3.5", G_13, "扫描中再点“添加文件 / 添加文件夹”", "按钮禁用，不会并发起第二个扫描"),

    ("1.4.1", G_14, "看任务栏托盘区", "有 HDM Assets 图标，复用应用图标，悬停 tooltip 为 HDM Assets"),
    ("1.4.2", G_14, "左键单击托盘图标", "主窗口显示 / 聚焦（不弹菜单）"),
    ("1.4.3", G_14, "右键单击托盘图标", "菜单依次为“显示主窗口”“添加素材”“——”“退出”"),
    ("1.4.4", G_14, "隐藏 / 盖住主窗口后点“显示主窗口”", "窗口恢复并置前"),
    ("1.4.5", G_14, "主窗口被别的程序盖住时点托盘“添加素材”", "先唤起并聚焦主窗口，再弹原生目录选择框（顺序不能反）"),
    ("1.4.6", G_14, "在托盘“添加素材”里选一个目录", "等价于“添加文件夹”，走同一套扫描浮层与刷新链路"),
    ("1.4.7", G_14, "点托盘“退出”", "应用退出，托盘图标消失"),

    ("1.5.1", G_15, "扫描完成", "系统通知“扫描完成 / 共入库 N 个素材”；Windows 开发模式可能不弹，以命令不报错为准，不阻塞"),
    ("1.5.2", G_15, "点卡片打开详情 → 点“定位文件”", "文件管理器打开所在目录并选中该文件（不是用默认程序打开文件内容）"),
    ("1.5.3", G_15, "对不存在 / 已删除的路径重复“定位文件”", "只打日志，界面不崩、不弹错误"),

    ("1.6.1", G_16, "点窗口关闭按钮", "应用正常退出，任务管理器中无残留 server 进程 / 端口"),
    ("1.6.2", G_16, "扫描进行中直接关闭窗口", "轮询与 server 一起停止，无卡死、无孤儿进程"),

    ("2.1.1", G_21, "打开应用", "两栏布局：左侧菜单（全部素材/未使用/已使用/智能集合/标签管理）+ 右侧内容区，无横向溢出"),
    ("2.1.2", G_21, "依次点三个固定菜单", "URL 依次为 /library/index、/library/unused、/library/used，标题变化，侧栏高亮跟随"),
    ("2.1.3", G_21, "点一个智能集合", "URL 为 /library/collections/<id>，页面顶部出现“集合条件”提示行"),
    ("2.1.4", G_21, "打开 /、/library、/index?q=美食", "都跳到 /library/index；最后一条的 ?q= 必须保留"),
    ("2.1.5", G_21, "带筛选条件的集合页按 F5 刷新", "路由、侧栏高亮、筛选条件、提示行全部还原"),

    ("2.2.1", G_22, "滚动列表", "虚拟滚动只渲染可见行（DOM 卡片数远小于总数），流畅不抖动"),
    ("2.2.2", G_22, "滚到底部", "自动加载下一页，底部出现加载态，不整屏闪"),
    ("2.2.3", G_22, "看缩略图未生成的素材", "显示占位图标；分析完成后自动替换为大图（无需手动刷新）"),
    ("2.2.4", G_22, "空库 / 筛选无结果", "分别显示“引导添加”和“清空筛选”两种不同文案"),

    ("2.3.1", G_23, "搜索框输入“美食”", "约 300ms 防抖后出结果；回车立即搜；清空恢复全部"),
    ("2.3.2", G_23, "搜“我的美食”（词在中间）", "不命中——中文前缀匹配是已知限制，不算 bug"),
    ("2.3.3", G_23, "设格式=png + 最小宽度 200", "结果正确，筛选面板角标为 2，条件 chip 两条"),
    ("2.3.4", G_23, "点 chip 的 × 与“重置”", "分别移除单条 / 清空全部条件并刷新列表"),
    ("2.3.5", G_23, "筛选后刷新窗口", "条件仍生效（URL 是唯一事实源）"),
    ("2.3.6", G_23, "输入 min > max 或非法颜色", "服务端 400，网格顶部显示错误文案，不是前端自己拦"),

    ("2.4.1", G_24, "设好筛选后点“存为集合”并命名", "弹窗确认后跳到新集合页，侧栏出现该集合"),
    ("2.4.2", G_24, "在集合里继续搜 / 继续筛", "条件叠加生效，页面不跳走；清空附加条件即恢复集合本身的结果"),
    ("2.4.3", G_24, "改集合名（集合项悬停 ✎）", "侧栏立即更新"),
    ("2.4.4", G_24, "删除正在看的集合（悬停 ✕ → 二次确认）", "集合从侧栏移除，页面自动退回“全部素材”，不对着已删 id 空转"),
    ("2.4.5", G_24, "新素材入库后回到集合", "符合条件的素材自动出现"),

    ("2.5.1", G_25, "点卡片 / Ctrl 点 / Shift 点", "单击开详情、切换选中、区间选中；顶部出现“已选 N 项”选择条"),
    ("2.5.2", G_25, "按 Esc / Ctrl+A", "分别清空选择 / 全选已加载"),
    ("2.5.3", G_25, "批量打标签后切到该标签", "这批素材都能查到；操作完成有 toast，选择被清空"),
    ("2.5.4", G_25, "批量删除", "二次确认弹窗；“同时删除磁盘文件”默认不勾；确认后列表移除，刷新后仍不存在"),
    ("2.5.5", G_25, "详情抽屉里改状态 / 改来源 / 加标签", "即时生效，卡片上的标签同步变化"),
    ("2.5.6", G_25, "详情里按 ← / →", "按当前列表顺序切换；输入框聚焦时不抢键盘"),
    ("2.5.7", G_25, "侧栏“标签管理”", "可新建 / 改名 / 改色 / 删除；重名显示 DUPLICATE_TAG；删除需确认并提示解除所有关联"),

    ("2.6.1", G_26, "往监控目录写入一张新图", "约 4s 内列表从 N 变 N+1，不需要手动刷新、没有轮询式抖动"),
    ("2.6.2", G_26, "观察右上角", "正常情况下无“实时更新已断开”提示"),
    ("2.6.3", G_26, "停掉 server 再启动", "断线期间右上角出现“实时更新已断开，正在重连…”，恢复后提示消失"),

    ("2.7.1", G_27, "同一套数据分别在桌面端和浏览器端打开", "除“添加文件 / 添加文件夹”在浏览器禁用外，列表、筛选、集合、批量、详情行为一致"),
    ("2.7.2", G_27, "两种窗口尺寸（约 1200×800 与 960×640）", "布局不溢出，文字与卡片对比度正常"),
]

STATUS_BLANK = "☐ 未验收"
STATUS_PASS = "☑ 通过"
STATUS_FAIL = "✗ 失败"
STATUS_BLOCK = "⚠ 阻塞"
STATUS_NA = "— 不适用"
STATUS_OPTIONS = f"{STATUS_BLANK},{STATUS_PASS},{STATUS_FAIL},{STATUS_BLOCK},{STATUS_NA}"

wb = Workbook()
wb.properties.title = "桌面端GUI验收清单"

# ---------- Sheet 1：验收清单（明细） ----------
ws = wb.active
ws.title = "验收清单"
headers = ["编号", "分组", "操作（怎么做）", "预期结果（怎样算通过）", "状态", "验收日期", "备注 / 未通过现象"]
for col, name in enumerate(headers, start=1):
    cell = ws.cell(row=1, column=col, value=name)
    cell.font = HEADER_FONT
    cell.fill = HEADER_FILL
    cell.alignment = CENTER
    cell.border = BORDER

DATA_START = 2
DATA_END = DATA_START + len(ITEMS) - 1
for offset, (code, group, action, expected) in enumerate(ITEMS):
    row = DATA_START + offset
    ws.cell(row=row, column=1, value=code).alignment = CENTER
    ws.cell(row=row, column=2, value=group).alignment = WRAP_TOP
    ws.cell(row=row, column=3, value=action).alignment = WRAP_TOP
    ws.cell(row=row, column=4, value=expected).alignment = WRAP_TOP
    status_cell = ws.cell(row=row, column=5, value=STATUS_BLANK)
    status_cell.alignment = CENTER
    status_cell.fill = LIGHT_FILL
    ws.cell(row=row, column=6, value=None).alignment = CENTER
    ws.cell(row=row, column=7, value=None).alignment = WRAP_TOP
    for col in range(1, 8):
        c = ws.cell(row=row, column=col)
        c.border = BORDER
        if col != 5:
            c.font = Font(color=XL_TEXT)

widths = {"A": 9, "B": 24, "C": 38, "D": 52, "E": 14, "F": 14, "G": 38}
for col, width in widths.items():
    ws.column_dimensions[col].width = width
ws.freeze_panes = "C2"
ws.auto_filter.ref = f"A1:G{DATA_END}"

status_validation = DataValidation(type="list", formula1=f'"{STATUS_OPTIONS}"', allow_blank=False)
status_validation.error = "请从下拉里选状态"
status_validation.errorTitle = "状态无效"
status_validation.showErrorMessage = True
ws.add_data_validation(status_validation)
status_validation.add(f"E{DATA_START}:E{DATA_END}")

status_range = f"E{DATA_START}:E{DATA_END}"
ws.conditional_formatting.add(
    status_range,
    FormulaRule(formula=[f'$E{DATA_START}="{STATUS_PASS}"'],
                fill=PatternFill("solid", fgColor=XL_PASSED_BG),
                font=Font(color=XL_PASSED_FG, bold=True)),
)
ws.conditional_formatting.add(
    status_range,
    FormulaRule(formula=[f'$E{DATA_START}="{STATUS_FAIL}"'],
                fill=PatternFill("solid", fgColor=XL_FAILED_BG),
                font=Font(color=XL_FAILED_FG, bold=True)),
)
ws.conditional_formatting.add(
    status_range,
    FormulaRule(formula=[f'$E{DATA_START}="{STATUS_BLOCK}"'],
                fill=PatternFill("solid", fgColor=XL_BLOCK_BG),
                font=Font(color=XL_BLOCK_FG, bold=True)),
)

# ---------- Sheet 2：进度汇总（公式引用明细） ----------
summary = wb.create_sheet("进度汇总")
summary.merge_cells("A1:G1")
summary["A1"] = "桌面端 GUI 验收进度（随“验收清单”的状态列自动更新）"
summary["A1"].font = Font(bold=True, size=13, color=XL_HEADER_TEXT)
summary["A1"].fill = PatternFill("solid", fgColor=XL_ACCENT)
summary["A1"].alignment = CENTER

SUM_HEADERS = ["分组", "总项数", "通过", "失败", "阻塞", "未验收", "完成率"]
for col, name in enumerate(SUM_HEADERS, start=1):
    cell = summary.cell(row=2, column=col, value=name)
    cell.font = HEADER_FONT
    cell.fill = HEADER_FILL
    cell.alignment = CENTER
    cell.border = BORDER

SUM_START = 3
SUM_END = SUM_START + len(GROUPS) - 1
TOTAL_ROW = SUM_END + 1
detail_group = f"'验收清单'!$B${DATA_START}:$B${DATA_END}"
detail_status = f"'验收清单'!$E${DATA_START}:$E${DATA_END}"

for offset, group in enumerate(GROUPS):
    row = SUM_START + offset
    summary.cell(row=row, column=1, value=group).alignment = WRAP_TOP
    summary.cell(row=row, column=2, value=f"=COUNTIF({detail_group},$A{row})")
    summary.cell(row=row, column=3, value=f'=COUNTIFS({detail_group},$A{row},{detail_status},"{STATUS_PASS}")')
    summary.cell(row=row, column=4, value=f'=COUNTIFS({detail_group},$A{row},{detail_status},"{STATUS_FAIL}")')
    summary.cell(row=row, column=5, value=f'=COUNTIFS({detail_group},$A{row},{detail_status},"{STATUS_BLOCK}")')
    summary.cell(row=row, column=6, value=f'=COUNTIFS({detail_group},$A{row},{detail_status},"{STATUS_BLANK}")')
    summary.cell(row=row, column=7, value=f'=IF(OR(B{row}="",B{row}=0),"",C{row}/B{row})')
    for col in range(1, 8):
        c = summary.cell(row=row, column=col)
        c.border = BORDER
        if col > 1:
            c.alignment = CENTER
        if col == 7:
            c.number_format = "0.0%"

summary.cell(row=TOTAL_ROW, column=1, value="合计")
for col in range(2, 7):
    letter = chr(ord("A") + col - 1)
    summary.cell(row=TOTAL_ROW, column=col, value=f"=SUM({letter}{SUM_START}:{letter}{SUM_END})")
summary.cell(row=TOTAL_ROW, column=7, value=f'=IF(OR(B{TOTAL_ROW}="",B{TOTAL_ROW}=0),"",C{TOTAL_ROW}/B{TOTAL_ROW})')
for col in range(1, 8):
    c = summary.cell(row=TOTAL_ROW, column=col)
    c.font = Font(bold=True, color=XL_HEADER_TEXT)
    c.fill = PatternFill("solid", fgColor=XL_ACCENT)
    c.alignment = CENTER
    c.border = BORDER
summary.cell(row=TOTAL_ROW, column=7).number_format = "0.0%"

for col, width in {"A": 30, "B": 10, "C": 10, "D": 10, "E": 10, "F": 11, "G": 12}.items():
    summary.column_dimensions[col].width = width
summary.freeze_panes = "A3"
summary.conditional_formatting.add(
    f"G{SUM_START}:G{SUM_END}",
    CellIsRule(operator="greaterThanOrEqual", formula=["1"],
               fill=PatternFill("solid", fgColor=XL_PASSED_BG),
               font=Font(color=XL_PASSED_FG, bold=True)),
)
summary.conditional_formatting.add(
    f"G{SUM_START}:G{SUM_END}",
    CellIsRule(operator="lessThan", formula=["0.5"],
               fill=PatternFill("solid", fgColor=XL_FAILED_BG),
               font=Font(color=XL_FAILED_FG)),
)

# ---------- Sheet 3：说明 ----------
notes = wb.create_sheet("说明")
notes["A1"] = "使用说明"
notes["A1"].font = Font(bold=True, size=13, color=XL_HEADER_TEXT)
notes["A1"].fill = PatternFill("solid", fgColor=XL_ACCENT)
note_lines = [
    "1. 在“验收清单”的 E 列用下拉选状态：☐ 未验收 / ☑ 通过 / ✗ 失败 / ⚠ 阻塞 / — 不适用。",
    "2. “进度汇总”按分组自动统计，完成率 = 通过数 / 总项数，无需手工维护。",
    "3. 未通过的条目请在 G 列写现象与复现步骤；Windows 开发模式通知不弹属已知限制，不算失败。",
    "4. 本清单只含必须在真实 Tauri 桌面壳里手工点击的项；自动化部分见 docs/iterations/06、07 的验收表。",
    "5. 源文档：docs/桌面端GUI验收清单.md；勾选完成后回填 docs/PROGRESS.md 的人工 GUI 复验项。",
]
for idx, line in enumerate(note_lines, start=3):
    notes.cell(row=idx, column=1, value=line).alignment = WRAP_TOP
notes.column_dimensions["A"].width = 110

wb.save(OUTPUT)
print(f"saved: {OUTPUT}")
print(f"items: {len(ITEMS)}, groups: {len(GROUPS)}, detail rows: {DATA_START}-{DATA_END}")
