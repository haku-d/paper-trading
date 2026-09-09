"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  LayoutDashboard,
  TrendingUp,
  BookOpen,
  BarChart2,
  Search,
  Activity,
  Gauge,
  Bell,
  Settings,
  LineChart,
  Key,
  ChevronLeft,
  Bot,
  Zap,
  Sparkles,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

type NavItem = {
  label: string;
  href: string;
  icon: LucideIcon;
};

const navItems: NavItem[] = [
  { label: "Dashboard", href: "/", icon: LayoutDashboard },
  { label: "Portfolio", href: "/portfolio", icon: TrendingUp },
  { label: "Trade", href: "/trade", icon: LineChart },
  { label: "Orders", href: "/orders", icon: BookOpen },
  { label: "Markets", href: "/markets", icon: BarChart2 },
  { label: "Screener", href: "/screener", icon: Search },
  { label: "Analysis", href: "/analysis", icon: Activity },
  { label: "Engine", href: "/engine", icon: Gauge },
  { label: "Alerts", href: "/alerts", icon: Bell },
];

const adminNavItems: NavItem[] = [
  { label: "Account Requests", href: "/account-requests", icon: UserPlus },
];

const bottomNavItems: NavItem[] = [
  { label: "MCP Setup", href: "/mcp", icon: Bot },
  { label: "Brokerage", href: "/settings/brokerage", icon: Zap },
  { label: "API Keys", href: "/settings/api-keys", icon: Key },
  { label: "AI Settings", href: "/settings/ai", icon: Sparkles },
  { label: "Settings", href: "/settings", icon: Settings },
];

function isNavItemActive(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(href + "/");
}

function NavLink({
  item,
  isActive,
  collapsed,
}: {
  item: NavItem;
  isActive: boolean;
  collapsed: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          href={item.href}
          className={cn(
            "flex items-center gap-3 rounded-md px-2 py-2 text-sm font-medium transition-colors",
            isActive
              ? "bg-sidebar-primary/10 text-sidebar-primary"
              : "text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground",
            collapsed && "justify-center px-2",
          )}
        >
          <item.icon className="size-4 shrink-0" />
          {!collapsed && <span>{item.label}</span>}
        </Link>
      </TooltipTrigger>
      {collapsed && <TooltipContent side="right">{item.label}</TooltipContent>}
    </Tooltip>
  );
}

export function Sidebar({ showAdmin = false }: { showAdmin?: boolean }) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const forceCollapsed = isNavItemActive(pathname, "/analysis");
  const isCollapsed = collapsed || forceCollapsed;

  useEffect(() => {
    const smallScreenQuery = window.matchMedia("(max-width: 767px)");
    const handleScreenSizeChange = (event: MediaQueryListEvent | MediaQueryList) => {
      if (event.matches) {
        setCollapsed(true);
      }
    };

    handleScreenSizeChange(smallScreenQuery);
    smallScreenQuery.addEventListener("change", handleScreenSizeChange);

    return () => {
      smallScreenQuery.removeEventListener("change", handleScreenSizeChange);
    };
  }, []);

  return (
    <TooltipProvider delayDuration={0}>
      <aside
        className={cn(
          "relative flex h-full flex-col border-r bg-sidebar transition-all duration-300",
          isCollapsed ? "w-14" : "w-56",
        )}
      >
        <ScrollArea className="flex-1 py-2">
          <nav className="flex flex-col gap-1 px-2">
            {navItems.map((item) => (
              <NavLink
                key={item.href}
                item={item}
                isActive={isNavItemActive(pathname, item.href)}
                collapsed={isCollapsed}
              />
            ))}
            {showAdmin &&
              adminNavItems.map((item) => (
                <NavLink
                  key={item.href}
                  item={item}
                  isActive={isNavItemActive(pathname, item.href)}
                  collapsed={isCollapsed}
                />
              ))}
          </nav>
        </ScrollArea>

        <div className="flex flex-col gap-1 px-2 pb-4">
          <Separator className="mb-2" />
          {bottomNavItems.map((item) => (
            <NavLink
              key={item.href}
              item={item}
              isActive={isNavItemActive(pathname, item.href)}
              collapsed={isCollapsed}
            />
          ))}
        </div>

        <button
          type="button"
          aria-label={forceCollapsed ? "Sidebar collapsed on analysis page" : isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!isCollapsed}
          disabled={forceCollapsed}
          onClick={() => setCollapsed(!collapsed)}
          className={cn(
            "absolute -right-3 top-5 flex size-6 items-center justify-center rounded-full border bg-background shadow-sm transition-transform z-10",
            forceCollapsed ? "cursor-default opacity-70" : "hover:bg-accent",
            isCollapsed && "rotate-180",
          )}
        >
          <ChevronLeft className="size-3" />
        </button>
      </aside>
    </TooltipProvider>
  );
}
