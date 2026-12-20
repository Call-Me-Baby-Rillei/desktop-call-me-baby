import type { ReactNode } from "react";
import {
  Eye,
  HeadphoneOff,
  Headphones,
  LoaderCircle,
  Mic,
  MicOff,
  Monitor,
  PhoneOff,
  ScreenShare,
  Volume2,
} from "lucide-react";
import { UserAvatar } from "@/components/UserAvatar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

// Compartilhado entre o app web e o desktop.

export type SidebarParticipant = {
  id: string;
  name: string;
  isSelf?: boolean;
  isSpeaking?: boolean;
  isSharing?: boolean;
  isWatching?: boolean;
  isMuted?: boolean;
  isDeafened?: boolean;
};

/** Pessoas de um canal, listadas logo abaixo dele na barra do servidor. */
export function ChannelPeople({
  people,
  volumes,
  onVolumeChange,
}: {
  people: SidebarParticipant[];
  volumes?: Map<string, number>;
  onVolumeChange?: (id: string, volume: number) => void;
}) {
  if (!people.length) return null;
  return (
    <ul className="mb-1 space-y-px pl-6" aria-label="Pessoas no canal">
      {people.map((p) => {
        const row = (
          <>
            <UserAvatar
              name={p.name}
              className={cn(
                "size-5 shrink-0 text-[10px] transition-shadow",
                p.isSpeaking &&
                  "ring-2 ring-success ring-offset-1 ring-offset-sidebar",
              )}
            />
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                p.isSpeaking ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {p.name}
              {p.isSelf && <span className="sr-only"> (você)</span>}
              {p.isSpeaking && <span className="sr-only">, falando</span>}
            </span>
            <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
              {p.isSharing && (
                <Monitor
                  className="size-3.5 text-primary"
                  aria-label="Compartilhando a tela"
                />
              )}
              {p.isWatching && (
                <Eye className="size-3.5" aria-label="Assistindo" />
              )}
              {p.isMuted && (
                <MicOff
                  className="size-3.5 text-destructive"
                  aria-label="Microfone silenciado"
                />
              )}
              {p.isDeafened && (
                <HeadphoneOff
                  className="size-3.5 text-destructive"
                  aria-label="Som da sala desligado"
                />
              )}
            </span>
          </>
        );
        const base =
          "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] leading-5";
        return (
          <li key={p.id}>
            {onVolumeChange && !p.isSelf ? (
              <Popover>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    aria-label={`Volume de ${p.name}`}
                    className={cn(
                      base,
                      "outline-none transition-colors hover:bg-sidebar-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50",
                    )}
                  >
                    {row}
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  side="right"
                  align="center"
                  sideOffset={8}
                  className="w-60 p-3"
                >
                  <p className="mb-2.5 truncate text-xs font-medium">
                    Volume de {p.name}
                  </p>
                  <div className="flex items-center gap-2">
                    <Volume2
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <Slider
                      aria-label={`Volume de ${p.name}`}
                      min={0}
                      max={100}
                      step={5}
                      value={[Math.round((volumes?.get(p.id) ?? 1) * 100)]}
                      onValueChange={([next]) =>
                        onVolumeChange(p.id, next / 100)
                      }
                    />
                    <span className="w-9 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                      {Math.round((volumes?.get(p.id) ?? 1) * 100)}%
                    </span>
                  </div>
                </PopoverContent>
              </Popover>
            ) : (
              <div className={base}>{row}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export type CallStatus = "connecting" | "connected" | "reconnecting";

const statusText: Record<CallStatus, string> = {
  connecting: "Conectando…",
  connected: "Voz conectada",
  reconnecting: "Reconectando…",
};

function ControlButton({
  label,
  busy,
  children,
  className,
  ...props
}: {
  label: string;
  busy?: boolean;
  children: ReactNode;
} & React.ComponentProps<typeof Button>) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon"
          aria-label={label}
          aria-busy={busy}
          disabled={busy}
          className={cn(
            "h-9 flex-1 rounded-lg transition-[color,background-color,border-color,box-shadow,transform] active:translate-y-px",
            className,
          )}
          {...props}
        >
          {busy ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            children
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={8}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

/** Estado e ações da chamada, acima do card da conta. */
export function CallPanel({
  channel,
  server,
  status,
  pingMs,
  micEnabled,
  deafened,
  micBusy = false,
  deafBusy = false,
  audioBlocked = false,
  onEnableAudio,
  onToggleMic,
  onToggleDeafen,
  share,
  shareOpen,
  onShareOpenChange,
  onLeave,
}: {
  channel: string;
  server: string;
  status: CallStatus;
  pingMs?: number | null;
  micEnabled: boolean;
  deafened: boolean;
  micBusy?: boolean;
  deafBusy?: boolean;
  audioBlocked?: boolean;
  onEnableAudio?: () => void;
  onToggleMic: () => void;
  onToggleDeafen: () => void;
  /** Sem share o botão de compartilhar some, como antes de conectar. */
  share?: {
    label: string;
    active?: boolean;
    busy?: boolean;
    content: ReactNode;
  };
  shareOpen?: boolean;
  onShareOpenChange?: (open: boolean) => void;
  onLeave: () => void;
}) {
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
  const ping =
    status === "connected" && pingMs != null ? Math.round(pingMs) : null;
  const quality =
    ping === null ? null : ping < 100 ? "boa" : ping < 250 ? "média" : "ruim";

  return (
    <Card
      size="sm"
      className="gap-2.5 border border-sidebar-border bg-card/75 p-2.5 text-card-foreground shadow-none"
      aria-label="Chamada"
    >
      <div className="flex min-w-0 items-start gap-2 px-0.5">
        <span
          aria-hidden="true"
          className={cn(
            "mt-1.5 size-2 shrink-0 rounded-full",
            status === "connected"
              ? "bg-success"
              : "animate-pulse bg-amber-400",
          )}
        />
        <div className="min-w-0 flex-1">
          <p
            role="status"
            className={cn(
              "flex items-center gap-1.5 text-[13px] leading-5 font-medium",
              status === "connected" ? "text-success" : "text-amber-400",
            )}
          >
            {statusText[status]}
            {ping !== null && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    tabIndex={0}
                    className={cn(
                      "rounded px-1 text-[11px] font-normal tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                      quality === "boa" && "text-muted-foreground",
                      quality === "média" && "text-amber-400",
                      quality === "ruim" && "text-destructive",
                    )}
                    aria-label={`Ping de ${ping} milissegundos, conexão ${quality}`}
                  >
                    {ping} ms
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={6}>
                  Ping até o servidor de voz
                </TooltipContent>
              </Tooltip>
            )}
          </p>
          <p
            className="truncate text-[11px] leading-4 text-muted-foreground"
            title={`${channel} / ${server}`}
          >
            {channel} / {server}
          </p>
        </div>
      </div>

      {audioBlocked && onEnableAudio && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="w-full"
          onClick={onEnableAudio}
        >
          <Volume2 aria-hidden="true" />
          Liberar áudio da sala
        </Button>
      )}

      <div className="flex items-center gap-1.5">
        <ControlButton
          label={micLabel}
          busy={micBusy}
          variant={micEnabled ? "secondary" : "destructive"}
          onClick={onToggleMic}
        >
          {micEnabled ? (
            <Mic className="size-4" aria-hidden="true" />
          ) : (
            <MicOff className="size-4" aria-hidden="true" />
          )}
        </ControlButton>
        <ControlButton
          label={deafenLabel}
          busy={deafBusy}
          variant={deafened ? "destructive" : "secondary"}
          onClick={onToggleDeafen}
        >
          {deafened ? (
            <HeadphoneOff className="size-4" aria-hidden="true" />
          ) : (
            <Headphones className="size-4" aria-hidden="true" />
          )}
        </ControlButton>
        {share && (
          <Popover open={shareOpen} onOpenChange={onShareOpenChange}>
            <Tooltip>
              <TooltipTrigger asChild>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant={share.active ? "default" : "secondary"}
                    size="icon"
                    aria-label={share.label}
                    aria-busy={share.busy}
                    disabled={share.busy}
                    aria-haspopup="dialog"
                    className="h-9 flex-1 rounded-lg transition-[color,background-color,border-color,box-shadow,transform] active:translate-y-px"
                  >
                    {share.busy ? (
                      <LoaderCircle
                        className="size-4 animate-spin"
                        aria-hidden="true"
                      />
                    ) : share.active ? (
                      <Monitor className="size-4" aria-hidden="true" />
                    ) : (
                      <ScreenShare className="size-4" aria-hidden="true" />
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
              align="start"
              sideOffset={10}
              collisionPadding={12}
              aria-label={share.label}
              className="w-80 max-w-[calc(100vw-1.5rem)] p-4 shadow-xl"
            >
              {share.content}
            </PopoverContent>
          </Popover>
        )}
        <ControlButton
          label="Sair da sala"
          variant="destructive"
          onClick={onLeave}
          className="bg-destructive text-white hover:bg-destructive/85 dark:bg-destructive dark:hover:bg-destructive/85"
        >
          <PhoneOff className="size-4" aria-hidden="true" />
        </ControlButton>
      </div>

      <p className="sr-only" aria-live="polite">
        {micEnabled ? "Microfone ligado." : "Microfone silenciado."}{" "}
        {deafened ? "Som da sala desligado." : "Som da sala ligado."}
      </p>
    </Card>
  );
}
