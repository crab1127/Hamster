import { cn } from "cn";

export const Content = ({ children, className }: { children: React.ReactNode, className?: string }) => {
  return (
    <div className={cn("relative overflow-hidden bg-card rounded-tl-sm", className)} style={{boxShadow: '0 0 10px 0 var(--sidebar-border)'}}>
      {children}
    </div>
  );
};