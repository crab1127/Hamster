import { translate } from "@/i18n";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { settingsApi } from "@/api/assets";
import type { AppSettingsDTO } from "@/api/types";
import { describeError } from "@/lib/errors";
import { toast } from "@hdm/ui/components/toast";

export const SETTINGS_QUERY_KEY = ["app-settings"] as const;

/**
 * 读取应用偏好（跨库全局 KV）。
 *
 * 全局查询走根 QueryClient（本页不在库路由下），无需库 id；
 * `placeholderData` 用空对象，让各设置项读到 defaults.ts 里的回退值，首屏不闪。
 */
export function useSettings() {
  return useQuery<AppSettingsDTO>({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: settingsApi.get,
    staleTime: 30_000,
    placeholderData: { values: {} },
  });
}

/**
 * 更新若干设置项。成功时把返回的「合并后全量值」直接写入缓存（省一次 GET），
 * 失败弹 toast。调用方传空串即可恢复服务端默认值。
 */
export function useUpdateSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (values: Record<string, string>) => settingsApi.update(values),
    // 乐观更新：单选类控件点下去要立刻高亮，不等一个网络往返。
    onMutate: (values) => {
      const previous = client.getQueryData<AppSettingsDTO>(SETTINGS_QUERY_KEY);
      client.setQueryData<AppSettingsDTO>(SETTINGS_QUERY_KEY, {
        values: { ...(previous?.values ?? {}), ...values },
      });
      return { previous };
    },
    onSuccess: (dto) => {
      client.setQueryData(SETTINGS_QUERY_KEY, dto);
    },
    onError: (cause, _values, context) => {
      if (context?.previous) {
        client.setQueryData(SETTINGS_QUERY_KEY, context.previous);
      }
      toast.add({
        title: translate("保存设置失败"),
        description: describeError(cause),
        type: "error",
      });
    },
  });
}
