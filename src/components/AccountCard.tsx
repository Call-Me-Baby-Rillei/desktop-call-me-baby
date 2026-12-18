import { useEffect, useState } from "react";
import { LoaderCircle, LogOut, Settings } from "lucide-react";
import { UserAvatar } from "@/components/UserAvatar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const MOTION_KEY = "callmebaby.reduce-motion";

export function AccountCard({
  username,
  onLogout,
  logoutBusy = false,
  className,
}: {
  username: string;
  onLogout?: () => void | Promise<void>;
  logoutBusy?: boolean;
  className?: string;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [reduceMotion, setReduceMotion] = useState<boolean | null>(null);

  useEffect(() => {
    const stored = localStorage.getItem(MOTION_KEY);
    setReduceMotion(
      stored === null
        ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
        : stored === "true",
    );
  }, []);

  useEffect(() => {
    if (reduceMotion === null) return;
    document.documentElement.classList.toggle("reduce-motion", reduceMotion);
  }, [reduceMotion]);

  function changeReduceMotion(checked: boolean) {
    setReduceMotion(checked);
    localStorage.setItem(MOTION_KEY, String(checked));
  }

  const logoutLabel = logoutBusy ? "Saindo da conta…" : "Sair da conta";

  return (
    <Card
      size="sm"
      className={cn(
        "flex-row items-center gap-2.5 border border-sidebar-border bg-card/75 px-2.5 py-2.5 text-card-foreground shadow-none",
        className,
      )}
    >
      <UserAvatar name={username} className="size-8 shrink-0" />
      <div className="min-w-0 flex-1">
        <p
          className="truncate text-[13px] leading-5 font-medium"
          title={username}
        >
          {username}
        </p>
        <p className="text-[11px] leading-4 text-muted-foreground">Sua conta</p>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <Popover open={settingsOpen} onOpenChange={setSettingsOpen}>
          <Tooltip>
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Configurações"
                >
                  <Settings aria-hidden="true" />
                </Button>
              </PopoverTrigger>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={8}>
              Configurações
            </TooltipContent>
          </Tooltip>
          <PopoverContent
            side="top"
            align="end"
            sideOffset={8}
            collisionPadding={12}
            aria-label="Configurações"
            className="w-72 max-w-[calc(100vw-1.5rem)] p-4 shadow-xl"
          >
            <div className="space-y-3">
              <div>
                <h2 className="text-sm font-semibold">Configurações</h2>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  Preferências deste dispositivo.
                </p>
              </div>
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-muted/25 p-2.5">
                <Checkbox
                  id="reduce-motion-preference"
                  checked={reduceMotion === true}
                  disabled={reduceMotion === null}
                  onCheckedChange={(checked) =>
                    changeReduceMotion(checked === true)
                  }
                  aria-label="Reduzir animações"
                  className="mt-0.5"
                />
                <span className="min-w-0 space-y-0.5">
                  <span className="block text-xs font-medium">
                    Reduzir animações
                  </span>
                  <span className="block text-[11px] leading-4 text-muted-foreground">
                    Diminui transições e efeitos de movimento.
                  </span>
                </span>
              </label>
            </div>
          </PopoverContent>
        </Popover>

        {onLogout && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={logoutLabel}
                aria-busy={logoutBusy}
                disabled={logoutBusy}
                onClick={() => void onLogout()}
              >
                {logoutBusy ? (
                  <LoaderCircle
                    aria-hidden="true"
                    className="animate-spin"
                  />
                ) : (
                  <LogOut aria-hidden="true" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={8}>
              {logoutLabel}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </Card>
  );
}
