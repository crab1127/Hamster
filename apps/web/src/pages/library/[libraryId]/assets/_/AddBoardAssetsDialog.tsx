import { translate } from "@/i18n";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@hdm/ui/components/dialog";
import { Button } from "@hdm/ui/components/button";
import { assetsApi, searchApi } from "@/api/assets";
import { FileIcon } from "@/components/FileIcon";
import { useApiBaseUrl } from "@/api/useApiBaseUrl";
import type { AssetDTO } from "@/api/types";

interface AddBoardAssetsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existingIds: ReadonlySet<string>;
  /** 选中的素材交给父组件本地入图，再节流写回 content。 */
  onAdd: (assets: AssetDTO[]) => void;
}

/** 一页 120 条足够选：MVP 不做分页选择，避免弹窗变成第二个素材库。 */
const PICKER_PAGE_SIZE = 120;

/** 「添加素材」：从素材库挑已有素材导入为画布节点。 */
export function AddBoardAssetsDialog({
  open,
  onOpenChange,
  existingIds,
  onAdd,
}: AddBoardAssetsDialogProps) {
  const baseUrl = useApiBaseUrl();
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());

  const assets = useQuery({
    queryKey: ["assets", "board-picker"],
    queryFn: () => searchApi.search({ page: 1, page_size: PICKER_PAGE_SIZE }),
    enabled: open,
    staleTime: 15_000,
  });

  const items = useMemo(() => assets.data?.items ?? [], [assets.data]);

  const toggle = (id: string) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const confirm = () => {
    const picked = items.filter((asset) => selected.has(asset.id));
    if (picked.length === 0) return;
    onAdd(picked);
    setSelected(new Set());
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{translate("添加素材到画布")}</DialogTitle>
          <DialogDescription>
            {" "}{translate("选中的素材会以节点形式出现在画布上；已导入的会跳过，不会重复。")}{" "}</DialogDescription>
        </DialogHeader>

        <div className="max-h-[52vh] overflow-y-auto">
          {assets.isLoading ? (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">{translate("加载素材中…")}</p>
          ) : items.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">
              {" "}{translate("素材库还是空的，先扫描或导入一些素材。")}{" "}</p>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-2">
              {items.map((asset) => {
                const inBoard = existingIds.has(asset.id);
                const picked = selected.has(asset.id);
                return (
                  <button
                    key={asset.id}
                    type="button"
                    disabled={inBoard}
                    onClick={() => toggle(asset.id)}
                    className={
                      "group relative overflow-hidden rounded-lg border text-left transition-colors " +
                      (inBoard
                        ? "cursor-not-allowed border-border/60 opacity-45"
                        : picked
                          ? "border-primary ring-2 ring-primary/25"
                          : "border-border hover:border-primary/50")
                    }
                  >
                    <div className="flex h-[84px] items-center justify-center bg-muted/60">
                      {baseUrl && asset.has_thumbnail ? (
                        <img
                          src={assetsApi.thumbnailUrl(baseUrl, asset.id, "small")}
                          alt=""
                          className="h-full w-full object-cover"
                          loading="lazy"
                        />
                      ) : (
                        <FileIcon asset={asset} className="size-12" />
                      )}
                    </div>
                    <div className="truncate px-1.5 py-1 text-[10px]" title={asset.file_name}>
                      {asset.file_name}
                    </div>
                    {(picked || inBoard) && (
                      <span className="absolute right-1 top-1 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
                        <Check className="size-2.5" aria-hidden />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <DialogFooter>
          <span className="mr-auto text-[11px] text-muted-foreground">
            {" "}{translate("已选 {{p0}} 项", { p0: selected.size })}{" "}</span>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {" "}{translate("取消")}{" "}</Button>
          <Button disabled={selected.size === 0} onClick={confirm}>
            {translate("加入画布")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
