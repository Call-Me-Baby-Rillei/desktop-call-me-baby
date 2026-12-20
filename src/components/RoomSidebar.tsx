import type { ReactNode } from "react";
import {
  AudioLines,
  Eye,
  HeadphoneOff,
  Headphones,
  LoaderCircle,
  Mic,
  MicOff,
  Monitor,
  ScreenShare,
  Users,
  Volume2,
} from "lucide-react";
import { AccountCard } from "@/components/AccountCard";
import { UserAvatar } from "@/components/UserAvatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Slider } from "@/components/ui/slider";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type SidebarParticipant = {
  id: string;
  name: string;
  isSelf?: boolean;
  isSpeaking?: boolean;
  isSharing?: boolean;
  isWatching?: boolean;
};

type RoomSidebarProps = {
  participants: SidebarParticipant[];
  micEnabled: boolean;
  deafened: boolean;
  micBusy?: boolean;
  deafBusy?: boolean;
  audioBlocked?: boolean;
  onEnableAudio?: () => void;
  onToggleMic: () => void;
  onToggleDeafen: () => void;
  volumes?: Map<string, number>;
  onVolumeChange?: (id: string, volume: number) => void;
  /** Sem username o card da conta fica fora da barra, no layout geral. */
  username?: string;
  onLogout?: () => void | Promise<void>;
  logoutBusy?: boolean;
  share: {
    label: string;
    active?: boolean;
    busy?: boolean;
    content: ReactNode;
  };
  shareOpen: boolean;
  onShareOpenChange: (open: boolean) => void;
};

export function RoomSidebar({
  participants,
  micEnabled,
  deafened,
  micBusy = false,
  deafBusy = false,
  audioBlocked = false,
  onEnableAudio,
  onToggleMic,
  onToggleDeafen,
  volumes,
  onVolumeChange,
  username,
  onLogout,
  logoutBusy = false,
  share,
  shareOpen,
  onShareOpenChange,
}: RoomSidebarProps) {
  const micLabel = micBusy
    ? "Atualizando microfone…"
    : micEnabled
      ? "Silenciar microfone"
      : "Ativar microfone";
  const deafenLabel = deafBusy
    ? "Atualizando áudio…"
    : deafened
      ? "Voltar a ouvir"
      : "Ensurdecer";

  return (
    <aside className="flex max-h-[22rem] min-h-[14rem] flex-col overflow-hidden rounded-xl border border-sidebar-border bg-sidebar text-sidebar-foreground shadow-[0_18px_50px_-32px_rgb(0_0_0_/_0.9)] min-[720px]:max-h-none min-[720px]:min-h-0">
      <div className="flex shrink-0 items-center justify-between gap-3 px-4 pb-2.5 pt-3.5">
        <h2 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          <Users aria-hidden="true" className="size-3.5 text-primary" />
          Participantes
        </h2>
        <Badge
          variant="secondary"
          className="h-5 min-w-5 justify-center rounded-md px-1.5 text-[11px] tabular-nums"
          aria-label={`${participants.length} ${
            participants.length === 1 ? "pessoa na sala" : "pessoas na sala"
          }`}
        >
          {participants.length}
        </Badge>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        {participants.length ? (
          <ul className="space-y-0.5 px-2 pb-3" aria-label="Pessoas na sala">
            {participants.map((p) => (
              <li key={p.id}>
                <div
                  className={cn(
                    "flex items-start gap-2.5 rounded-lg px-2 py-2 transition-colors",
                    p.isSpeaking
                      ? "bg-success/10"
                      : "hover:bg-sidebar-accent/50",
                  )}
                >
                  <UserAvatar
                    name={p.name}
                    className={cn(
                      "mt-0.5 size-8",
                      p.isSpeaking &&
                        "ring-2 ring-success/80 ring-offset-2 ring-offset-sidebar",
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="truncate text-[13px] leading-5 font-medium"
                        title={p.name}
                      >
                        {p.name}
                      </span>
                      {p.isSelf && (
                        <Badge
                          variant="outline"
                          className="h-4 shrink-0 px-1.5 text-[10px] font-normal text-muted-foreground"
                        >
                          Você
                        </Badge>
                      )}
                    </div>
                    {(p.isSharing || p.isWatching || p.isSpeaking) && (
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4 text-muted-foreground">
                        {p.isSharing && (
                          <span className="inline-flex items-center gap-1">
                            <Monitor
                              aria-hidden="true"
                              className="size-3 text-primary"
                            />
                            Compartilhando
                          </span>
                        )}
                        {p.isWatching && (
                          <span className="inline-flex items-center gap-1">
                            <Eye aria-hidden="true" className="size-3" />
                            Assistindo
                          </span>
                        )}
                        {p.isSpeaking && (
                          <span className="inline-flex items-center gap-1 text-success">
                            <AudioLines
                              aria-hidden="true"
                              className="size-3"
                            />
                            Falando
                          </span>
                        )}
                      </div>
                    )}
                    {onVolumeChange && !p.isSelf && (
                      <div className="mt-2 flex items-center gap-2">
                        <Volume2
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                        <Slider
                          aria-label={`Volume de ${p.name}`}
                          min={0}
                          max={100}
                          step={5}
                          value={[
                            Math.round((volumes?.get(p.id) ?? 1) * 100),
                          ]}
                          onValueChange={([next]) =>
                            onVolumeChange(p.id, next / 100)
                          }
                        />
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1 pt-1">
                    {p.isSelf && !micEnabled && (
                      <MicOff
                        className="size-3.5 text-destructive"
                        aria-label="Seu microfone está silenciado"
                      />
                    )}
                    {p.isSelf && deafened && (
                      <HeadphoneOff
                        className="size-3.5 text-destructive"
                        aria-label="O som da sala está desligado para você"
                      />
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-4 py-6 text-center text-xs text-muted-foreground">
            Ninguém na sala por enquanto.
          </p>
        )}
      </ScrollArea>

      {audioBlocked && onEnableAudio && (
        <div className="mx-2.5 mb-2.5 rounded-lg border border-success/30 bg-success/10 p-2.5">
          <p className="mb-2 text-xs leading-4 text-foreground">
            O navegador bloqueou o áudio da sala.
          </p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="w-full"
            onClick={onEnableAudio}
          >
            <Volume2 aria-hidden="true" />
            Liberar áudio
          </Button>
        </div>
      )}

      <div className="shrink-0 space-y-2 border-t border-sidebar-border/70 p-2.5">
        <Card
          size="sm"
          className="flex-row items-center justify-center gap-1.5 border border-sidebar-border bg-card/75 p-1.5 text-card-foreground shadow-none"
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant={micEnabled ? "secondary" : "destructive"}
                size="icon-lg"
                aria-label={micLabel}
                aria-busy={micBusy}
                disabled={micBusy}
                onClick={onToggleMic}
                className="rounded-lg shadow-sm transition-[color,background-color,border-color,box-shadow,transform] active:translate-y-px"
              >
                {micBusy ? (
                  <LoaderCircle
                    className="size-[18px] animate-spin"
                    aria-hidden="true"
                  />
                ) : micEnabled ? (
                  <Mic className="size-[18px]" aria-hidden="true" />
                ) : (
                  <MicOff className="size-[18px]" aria-hidden="true" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={8}>
              {micLabel}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant={deafened ? "destructive" : "secondary"}
                size="icon-lg"
                aria-label={deafenLabel}
                aria-busy={deafBusy}
                disabled={deafBusy}
                onClick={onToggleDeafen}
                className="rounded-lg shadow-sm transition-[color,background-color,border-color,box-shadow,transform] active:translate-y-px"
              >
                {deafBusy ? (
                  <LoaderCircle
                    className="size-[18px] animate-spin"
                    aria-hidden="true"
                  />
                ) : deafened ? (
                  <HeadphoneOff
                    className="size-[18px]"
                    aria-hidden="true"
                  />
                ) : (
                  <Headphones
                    className="size-[18px]"
                    aria-hidden="true"
                  />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={8}>
              {deafenLabel}
            </TooltipContent>
          </Tooltip>

          <Popover open={shareOpen} onOpenChange={onShareOpenChange}>
            <Tooltip>
              <TooltipTrigger asChild>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant={share.active ? "default" : "secondary"}
                    size="icon-lg"
                    aria-label={share.label}
                    aria-busy={share.busy}
                    disabled={share.busy}
                    aria-haspopup="dialog"
                    className="rounded-lg shadow-sm transition-[color,background-color,border-color,box-shadow,transform] active:translate-y-px"
                  >
                    {share.busy ? (
                      <LoaderCircle
                        className="size-[18px] animate-spin"
                        aria-hidden="true"
                      />
                    ) : share.active ? (
                      <Monitor className="size-[18px]" aria-hidden="true" />
                    ) : (
                      <ScreenShare
                        className="size-[18px]"
                        aria-hidden="true"
                      />
                    )}
                  </Button>
                </PopoverTrigger>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={8}>
                {share.label}
              </TooltipContent>
            </Tooltip>
            <PopoverContent
              side="top"
              align="center"
              sideOffset={10}
              collisionPadding={12}
              aria-label={share.label}
              className="w-80 max-w-[calc(100vw-1.5rem)] p-4 shadow-xl"
            >
              {share.content}
            </PopoverContent>
          </Popover>
        </Card>

        {username && onLogout && (
          <AccountCard
            username={username}
            onLogout={onLogout}
            logoutBusy={logoutBusy}
          />
        )}

        <p className="sr-only" aria-live="polite">
          {micBusy
            ? "Atualizando microfone…"
            : micEnabled
              ? "Microfone ligado."
              : "Microfone silenciado."}{" "}
          {deafBusy
            ? "Atualizando áudio…"
            : deafened
              ? "Som da sala desligado."
              : "Som da sala ligado."}
        </p>
      </div>
    </aside>
  );
}
