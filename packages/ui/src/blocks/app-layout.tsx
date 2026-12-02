import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "../components/sidebar";

export interface AppLayoutMenuItem {
  code: string;
  label: string;
  icon?: string;
  category: string;
}

interface AppLayoutProps {
  children: React.ReactNode;
  /** 自定义侧栏 JSX（与 title/menu 互斥，优先级更高） */
  sidebar?: React.ReactNode;
  /** 侧栏顶部标题（配合 menu 使用） */
  title?: string;
  /** 菜单数据（配合 title 使用，自动渲染带分组的侧栏） */
  menu?: AppLayoutMenuItem[];
  /** 当前选中的菜单 code */
  activeCode?: string;
  /** 菜单选中回调 */
  onMenuSelect?: (code: string) => void;
}

function groupByCategory(items: AppLayoutMenuItem[]) {
  const map = new Map<string, AppLayoutMenuItem[]>();
  for (const item of items) {
    const list = map.get(item.category) ?? [];
    list.push(item);
    map.set(item.category, list);
  }
  return map;
}

export function AppLayout({
  children,
  sidebar,
  title,
  menu,
  activeCode,
  onMenuSelect,
}: AppLayoutProps) {
  const renderSidebar = () => {
    // 优先使用自定义 sidebar
    if (sidebar) return sidebar;

    // 如果提供了 menu 数据，自动渲染
    if (menu) {
      const grouped = groupByCategory(menu);
      return (
        <Sidebar className="h-full">
          {title && (
            <SidebarHeader className="border-b border-sidebar-border px-4 py-3 text-sm font-semibold">
              {title}
            </SidebarHeader>
          )}
          <SidebarContent>
            {[...grouped.entries()].map(([category, items]) => (
              <SidebarGroup key={category}>
                <SidebarGroupLabel>{category}</SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu>
                    {items.map((item) => (
                      <SidebarMenuItem key={item.code}>
                        <SidebarMenuButton
                          isActive={activeCode === item.code}
                          onClick={() => onMenuSelect?.(item.code)}
                        >
                          {item.icon && <span>{item.icon}</span>}
                          <span>{item.label}</span>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            ))}
          </SidebarContent>
        </Sidebar>
      );
    }

    return null;
  };

  return (
    <SidebarProvider>
      {renderSidebar()}
      <main className="relative flex-1">
        <SidebarTrigger className="absolute left-2 top-2" />
        {children}
      </main>
    </SidebarProvider>
  );
}
