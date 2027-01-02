import { SparklesIcon } from "lucide-react";
import { Button } from "@/components";
import { cn } from "@/lib/utils";
import { useLocation, useNavigate } from "react-router-dom";
import { openExternalUrl } from "@/lib/open-external";
import { useMenuItems, useVersion } from "@/hooks";

const ICON_TONES = [
  "sidebar-tone-blue",
  "sidebar-tone-teal",
  "sidebar-tone-violet",
  "sidebar-tone-warm",
  "sidebar-tone-coral",
  "sidebar-tone-blue",
  "sidebar-tone-teal",
  "sidebar-tone-violet",
  "sidebar-tone-warm",
];

export const Sidebar = () => {
  const { version, isLoading } = useVersion();
  const { menu, footerLinks, footerItems } = useMenuItems();

  const navigate = useNavigate();
  const activeRoute = useLocation().pathname;
  return (
    <aside className="sidebar-glass relative z-10 my-3 ml-3 flex w-60 flex-col rounded-[22px] pt-2 select-none">
      {/* Logo */}
      <div
        onClick={() => navigate("/dashboard")}
        className="flex h-16 cursor-pointer items-center gap-2.5 px-4 pt-8"
      >
        <div className="brand-mark flex size-8 items-center justify-center rounded-xl">
          <SparklesIcon className="size-4 text-white transition-all duration-300" />
        </div>
        <div className="flex flex-col">
          <h1 className="text-sm font-semibold tracking-tight text-white transition-all duration-300">
            Hyperly
          </h1>
          <span className="block text-[9px] font-medium tracking-wide text-white/55">
            {isLoading ? "Loading..." : `v${version}`}
          </span>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-6">
        {menu.map((item, index) => {
          const active =
            activeRoute === item.href ||
            (item.href !== "/dashboard" &&
              activeRoute.startsWith(`${item.href}/`));
          return (
            <button
              onClick={() => navigate(item.href)}
              key={`${item.label}-${index}`}
              data-active={active ? "true" : undefined}
              className={cn(
                "sidebar-nav-item flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-xs transition-colors lg:text-sm",
                active && "sidebar-nav-item-active"
              )}
            >
              <div className="flex items-center gap-3">
                <item.icon
                  className={cn(
                    "size-3.5 shrink-0 transition-all duration-300 lg:size-4",
                    active
                      ? "text-white"
                      : ICON_TONES[index % ICON_TONES.length]
                  )}
                />
                {item.label}
              </div>
              {item.count ? (
                <span className="flex size-5 items-center justify-center rounded-md bg-white/10 text-xs font-semibold text-white/75">
                  {item.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className="flex flex-col space-y-1 px-3 pb-3">
        <div className="mb-3 flex flex-row items-center justify-evenly gap-2">
          {footerLinks.map((item, index) => (
            <Button
              key={`${item.title}-${index}`}
              title={item.title}
              size="sm"
              variant="outline"
              className="border-white/15 bg-white/5 text-white/75 shadow-none hover:border-white/30 hover:bg-white/10 hover:text-white"
              onClick={() => {
                void openExternalUrl(item.link).catch((error) =>
                  console.error("Failed to open URL:", error)
                );
              }}
            >
              <item.icon className="size-3 transition-all duration-300 lg:size-4" />
            </Button>
          ))}
        </div>

        {footerItems.map((item, index) => (
          <a
            href={item.href}
            onClick={(event) => {
              if (item.href) {
                event.preventDefault();
                void openExternalUrl(item.href).catch((error) =>
                  console.error("Failed to open URL:", error)
                );
              }
              void item.action?.();
            }}
            target="_blank"
            rel="noopener noreferrer"
            key={`${item.label}-${index}`}
            className={cn(
              "flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-xs text-white/65 transition-all duration-300 hover:bg-white/10 hover:text-white lg:text-sm"
            )}
          >
            <div className="flex items-center gap-3">
              <item.icon className="size-3 transition-all duration-300 lg:size-4" />
              {item.label}
            </div>
          </a>
        ))}
      </div>
    </aside>
  );
};
