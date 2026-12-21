import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ChevronRight,
  Download,
  Gauge,
  LoaderCircle,
  Monitor,
  Phone,
  Play,
  RefreshCw,
  ScreenShare,
  Square,
  TriangleAlert,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import "./style.css";
import { AccountCard } from "@/components/AccountCard";
import { usePresenceSounds } from "@/components/sounds";
import { TextChannel } from "@/components/TextChannel";
import { AppHeader } from "@/components/AppHeader";
import {
  CallPanel,
  ChannelPeople,
  type SidebarParticipant,
} from "@/components/CallDock";
import {
  ServerShell,
  ShellPortal,
  type JoinTarget,
  type Request,
} from "@/components/ServerShell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

type Account = { username: string };
type Source = { id: string; title: string };
type Member = {
  id: string;
  name: string;
  stream: string;
  watching: string;
  playing: boolean;
};
type Channel = {
  members: Member[];
  id: string;
  muted: boolean;
  deaf: boolean;
  game: boolean;
  source: Source | null;
  quality: string;
  publishing: boolean;
  speaking: string[];
  notice: string;
};
type Video = {
  codec: string;
  hardware: boolean;
  fps: number | null;
  codecMs: number | null;
};
type Metrics = {
  cpu: number | null;
  ramMb: number | null;
  upload: Video | null;
  player: Video | null;
  pingMs: number | null;
  saving: boolean;
};
const show = (n: number | null, digits = 0) =>
  n === null
    ? "–"
    : n.toLocaleString("pt-BR", {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });
const describe = (label: string, v: Video | null) =>
  v &&
  `${label}: ${v.codec || "iniciando"}${v.hardware ? " (hardware)" : ""}, ${show(v.fps)} fps, ${show(v.codecMs, 1)} ms por quadro`;

function Notice({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="flex w-full items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">{message}</span>
    </div>
  );
}

function App() {
  const [user, setUser] = useState<Account | null>();
  const [channel, setChannel] = useState<Channel>();
  const [metrics, setMetrics] = useState<Metrics>();
  const [joining, setJoining] = useState(false);
  const [target, setTarget] = useState<JoinTarget | null>(null);
  const [slug, setSlug] = useState<string | null>(null);
  // Canal de texto aberto no centro; trocar de servidor fecha.
  const [text, setText] = useState<number | null>(null);
  const selectServer = useCallback((next: string | null) => {
    setSlug(next);
    setText(null);
  }, []);
  const openLink = useCallback(
    (url: string) =>
      void invoke("open_link", { url }).catch((e) => setError(String(e))),
    [],
  );
  // A chamada atual; trocar de canal espera ela terminar antes de entrar no próximo.
  const call = useRef<Promise<void> | null>(null);
  const request = useCallback<Request>(
    (method, path, body) =>
      invoke("api", { method, path, body: body ?? null }) as never,
    [],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sources, setSources] = useState<Source[]>();
  const [chosen, setChosen] = useState("");
  const [update, setUpdate] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [quality, setQuality] = useState("720p");
  const [loggingOut, setLoggingOut] = useState(false);
  const [controlBusy, setControlBusy] = useState<"mute" | "deafen" | null>(
    null,
  );
  const [shareOpen, setShareOpen] = useState(false);

  useEffect(() => {
    invoke<Account | null>("restore")
      .then(setUser)
      .catch((e) => {
        setUser(null);
        setError(String(e));
      });
    const stop = () => {
      void invoke("leave");
    };
    window.addEventListener("pagehide", stop);
    const ready = listen<Channel>("channel", (e) => setChannel(e.payload));
    const measured = listen<Metrics>("metrics", (e) => setMetrics(e.payload));
    return () => {
      window.removeEventListener("pagehide", stop);
      ready.then((off) => off());
      measured.then((off) => off());
    };
  }, []);
  useEffect(() => {
    if (joining) return;
    invoke<string | null>("check_update").then(setUpdate).catch(console.warn);
  }, [joining]);

  async function install() {
    setUpdating(true);
    setError("");
    try {
      await invoke("install_update");
    } catch (e) {
      setError(String(e));
      setUpdating(false);
    }
  }
  async function login(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      setUser(
        await invoke<Account>("login", {
          login: form.get("login"),
          password: form.get("password"),
          remember: form.has("remember"),
        }),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    setLoggingOut(true);
    setError("");
    try {
      await invoke("leave").catch(() => undefined);
      await invoke("logout");
      setError("");
    } catch (e) {
      setError(String(e));
    } finally {
      setUser(null);
      setChannel(undefined);
      setMetrics(undefined);
      setSources(undefined);
      setChosen("");
      setShareOpen(false);
      setLoggingOut(false);
    }
  }
  async function switchTo(next: JoinTarget) {
    if (call.current) {
      await invoke("leave").catch(() => undefined);
      await call.current;
    }
    const current = join(next);
    call.current = current;
    await current;
    if (call.current === current) call.current = null;
  }
  async function join(next: JoinTarget) {
    setTarget(next);
    setJoining(true);
    setError("");
    try {
      await invoke("join", { channel: next.id });
    } catch (e) {
      setError(String(e));
    } finally {
      setChannel(undefined);
      setMetrics(undefined);
      setJoining(false);
      setSources(undefined);
      setChosen("");
      setShareOpen(false);
      setControlBusy(null);
    }
  }
  async function action(type: string, params = {}) {
    setError("");
    try {
      await invoke("command", { action: { type, ...params } });
    } catch (e) {
      setError(String(e));
    }
  }
  async function toggleControl(type: "mute" | "deafen") {
    if (controlBusy) return;
    setControlBusy(type);
    await action(type);
    setControlBusy(null);
  }
  function leaveRoom() {
    setError("");
    void invoke("leave").catch((e) => setError(String(e)));
  }
  async function selectWindow() {
    setBusy(true);
    setChosen("");
    setError("");
    try {
      setSources(await invoke<Source[]>("windows"));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function changeShareOpen(open: boolean) {
    setShareOpen(open);
    setChosen("");
    if (open && !channel?.source) {
      void selectWindow();
    } else if (!open) {
      setSources(undefined);
    }
  }

  const me = channel?.members.find((p) => p.id === channel.id);
  const screens = channel?.members.filter((p) => p.stream) ?? [];
  const inRoom = Boolean(user && channel && me);
  usePresenceSounds(
    inRoom ? channel?.members.map((m) => m.id) : undefined,
    inRoom ? me?.id : undefined,
    channel?.deaf,
  );
  const notice = error || channel?.notice;
  const metricsSummary = metrics
    ? [
        `App: ${show(metrics.cpu, 1)}% de CPU, ${show(metrics.ramMb)} MB`,
        describe("Envio", metrics.upload),
        describe("Recepção", metrics.player),
        !metrics.saving && "Não foi possível salvar as métricas",
      ]
        .filter(Boolean)
        .join(" · ")
    : "Medindo desempenho…";
  const sidebarParticipants: SidebarParticipant[] =
    channel?.members.map((p) => ({
      id: p.id,
      name: p.name,
      isSelf: p.id === me?.id,
      isSpeaking: channel.speaking.includes(p.id),
      isSharing: Boolean(p.stream),
      isWatching: Boolean(p.watching),
      isMuted: p.id === me?.id && channel.muted,
      isDeafened: p.id === me?.id && channel.deaf,
    })) ?? [];

  const sharePanel =
    channel && me ? (
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <ScreenShare aria-hidden="true" className="size-4 text-primary" />
              Compartilhamento de janela
            </h2>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              Escolha uma janela e como ela será enviada para a sala.
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Fechar compartilhamento de janela"
            onClick={() => changeShareOpen(false)}
            className="-mr-1 -mt-1 shrink-0"
          >
            <X aria-hidden="true" />
          </Button>
        </div>

        {channel.source ? (
          <div className="space-y-3">
            <div className="rounded-lg border border-primary/30 bg-primary/10 p-3">
              <p className="flex items-center gap-2 text-xs font-medium">
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-success"
                />
                Compartilhamento ativo
              </p>
              <p
                className="mt-2 truncate text-sm font-medium"
                title={channel.source.title}
              >
                {channel.source.title}
              </p>
              <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
                {channel.quality}, 30 fps · Sem áudio do jogo
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              className="w-full"
              onClick={() => {
                void action("end");
                changeShareOpen(false);
              }}
            >
              <Square aria-hidden="true" />
              Encerrar compartilhamento
            </Button>
          </div>
        ) : sources === undefined ? (
          <div className="flex min-h-32 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border/80 bg-muted/20 p-4 text-center">
            {busy ? (
              <p
                role="status"
                className="flex items-center gap-2 text-xs text-muted-foreground"
              >
                <LoaderCircle
                  aria-hidden="true"
                  className="size-4 animate-spin"
                />
                Buscando janelas…
              </p>
            ) : (
              <>
                <p className="text-xs leading-5 text-muted-foreground">
                  Não foi possível carregar as janelas.
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void selectWindow()}
                >
                  Tentar novamente
                </Button>
              </>
            )}
          </div>
        ) : sources.length === 0 ? (
          <div className="space-y-3 rounded-lg border border-dashed border-border/80 bg-muted/20 p-4 text-center">
            <p className="text-xs leading-5 text-muted-foreground">
              Nenhuma janela visível. Verifique a permissão de gravação de tela.
            </p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void selectWindow()}
            >
              <RefreshCw aria-hidden="true" />
              Atualizar janelas
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="min-w-0 space-y-2">
              <Label
                htmlFor="window-picker"
                className="text-xs text-muted-foreground"
              >
                Janela para compartilhar
              </Label>
              <NativeSelect
                id="window-picker"
                value={chosen}
                onChange={(e) => setChosen(e.target.value)}
                className="w-full"
              >
                <NativeSelectOption value="">
                  Selecione uma janela
                </NativeSelectOption>
                {sources.map((w) => (
                  <NativeSelectOption key={w.id} value={w.id}>
                    {w.title}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label
                htmlFor="desktop-share-quality"
                className="text-xs text-muted-foreground"
              >
                Qualidade
              </Label>
              <NativeSelect
                id="desktop-share-quality"
                value={quality}
                onChange={(e) => setQuality(e.target.value)}
                className="w-full"
              >
                <NativeSelectOption value="720p">
                  720p, 30 fps
                </NativeSelectOption>
                <NativeSelectOption value="1080p">
                  1080p, 30 fps
                </NativeSelectOption>
              </NativeSelect>
            </div>
            <p className="text-xs leading-5 text-muted-foreground text-pretty">
              O primeiro espectador inicia a captura, sem áudio do jogo. 1080p
              usa mais CPU e internet.
            </p>
            <Button
              type="button"
              className="w-full"
              disabled={!chosen}
              onClick={() =>
                void action("share", {
                  source: sources.find((w) => w.id === chosen),
                  quality,
                })
              }
            >
              <ScreenShare aria-hidden="true" />
              Anunciar compartilhamento
            </Button>
          </div>
        )}
      </div>
    ) : null;

  return (
    <TooltipProvider delayDuration={200}>
      <div
        className={cn(
          "flex w-full flex-col",
          user ? "h-dvh overflow-hidden" : "min-h-dvh",
        )}
      >
        <a
          href="#conteudo"
          className="fixed left-4 top-3 z-50 -translate-y-24 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground shadow-lg transition-transform focus:translate-y-0 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:ring-offset-background"
        >
          Pular para o conteúdo
        </a>
        <AppHeader />

        {user ? (
          <ServerShell
            request={request}
            selected={slug}
            onSelect={selectServer}
            activeChannel={inRoom ? (target?.id ?? null) : null}
            joining={joining && !inRoom ? (target?.id ?? null) : null}
            onJoin={(next) => {
              if (!updating) void switchTo(next);
            }}
            text={text}
            onSelectText={setText}
            renderText={({ server, channel }) => (
              <TextChannel
                key={channel.id}
                request={request}
                server={server}
                channel={channel}
                username={user.username}
                openLink={openLink}
              />
            )}
            account={
              <AccountCard
                username={user.username}
                onLogout={logout}
                logoutBusy={loggingOut}
                className="w-full"
              />
            }
          >
            <main
              id="conteudo"
              className="flex min-h-0 flex-1 flex-col gap-3 outline-none"
              tabIndex={-1}
            >
              {update && !joining && (
                <div
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/10 px-4 py-3 text-sm sm:mx-4"
                  role="status"
                >
                  <span className="flex min-w-0 items-start gap-2">
                    <Download
                      aria-hidden="true"
                      className="mt-0.5 size-4 shrink-0 text-primary"
                    />
                    <span>
                      {updating
                        ? `Baixando a versão ${update}. O aplicativo vai reabrir sozinho.`
                        : `Versão ${update} disponível.`}
                    </span>
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    disabled={updating}
                    onClick={() => void install()}
                    className="shrink-0"
                  >
                    {updating && (
                      <LoaderCircle
                        aria-hidden="true"
                        className="animate-spin"
                      />
                    )}
                    {updating ? "Atualizando…" : "Atualizar"}
                  </Button>
                </div>
              )}

              {notice && <Notice message={notice} />}
              {inRoom && channel && me ? (
                <div className="flex min-h-0 w-full flex-1 flex-col gap-3">
                  <div className="flex shrink-0 flex-wrap items-baseline gap-x-2.5 gap-y-1 px-0.5">
                    <h1 className="text-lg font-semibold tracking-tight text-balance">
                      {target?.name}
                    </h1>
                    <span className="text-xs text-muted-foreground">
                      {target?.server}
                    </span>
                  </div>

                  <ShellPortal slot="people">
                    <ChannelPeople people={sidebarParticipants} />
                  </ShellPortal>
                  <ShellPortal slot="call">
                    <CallPanel
                      channel={target?.name ?? ""}
                      server={target?.server ?? ""}
                      status="connected"
                      pingMs={metrics?.pingMs}
                      micEnabled={!channel.muted}
                      deafened={channel.deaf}
                      micBusy={controlBusy === "mute"}
                      deafBusy={controlBusy === "deafen"}
                      onToggleMic={() => void toggleControl("mute")}
                      onToggleDeafen={() => void toggleControl("deafen")}
                      share={{
                        label: channel.source
                          ? "Gerenciar compartilhamento de janela"
                          : "Compartilhar janela",
                        active: Boolean(channel.source),
                        busy,
                        content: sharePanel,
                      }}
                      shareOpen={shareOpen}
                      onShareOpenChange={changeShareOpen}
                      onLeave={leaveRoom}
                    />
                  </ShellPortal>

                  <div className="flex min-h-0 flex-1 flex-col">
                    <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card/70 shadow-sm">
                      <div className="flex shrink-0 flex-wrap items-start gap-3 border-b border-border/70 px-4 py-3.5 sm:px-5">
                        <div className="min-w-0 space-y-0.5">
                          <h2 className="text-sm font-semibold tracking-tight">
                            Transmissões
                          </h2>
                          <p className="text-xs text-muted-foreground">
                            Assista ao que está ao vivo.
                          </p>
                        </div>
                      </div>

                      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 sm:p-5">
                        {!screens.length && (
                          <div className="flex min-h-52 flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-muted/15 p-6 text-center">
                            <span
                              aria-hidden="true"
                              className="mb-3 grid size-10 place-items-center rounded-xl border border-border bg-background/50 text-primary"
                            >
                              <Monitor className="size-5" />
                            </span>
                            <h3 className="text-sm font-medium">
                              Ninguém está transmitindo
                            </h3>
                            <p className="mt-1.5 max-w-xs text-xs leading-5 text-muted-foreground text-pretty">
                              Quando uma janela estiver disponível, escolha qual
                              assistir.
                            </p>
                          </div>
                        )}

                        {screens.length > 0 && (
                          <div className="space-y-2">
                            {screens.map((p) => {
                              const viewers = channel.members.filter(
                                (m) => m.watching === p.stream,
                              );
                              const mine = p.id === me.id;
                              const selected = me.watching === p.stream;
                              return (
                                <article
                                  key={p.stream}
                                  className={cn(
                                    "flex items-start justify-between gap-3 rounded-lg border px-3 py-3 transition-colors",
                                    selected
                                      ? "border-primary/40 bg-primary/5"
                                      : "border-border/70 bg-muted/20",
                                  )}
                                >
                                  <div className="min-w-0">
                                    <strong className="block truncate text-sm font-medium">
                                      {mine ? channel.source?.title : p.name}
                                    </strong>
                                    <p className="mt-1 text-xs leading-4 text-muted-foreground text-pretty">
                                      {mine && channel.publishing
                                        ? `Ao vivo em até ${channel.quality} · `
                                        : ""}
                                      {viewers.length
                                        ? viewers
                                            .map(
                                              (v) =>
                                                v.name +
                                                (v.playing
                                                  ? " assistindo"
                                                  : " conectando"),
                                            )
                                            .join(", ")
                                        : "Aguardando espectadores"}
                                    </p>
                                  </div>
                                  {!mine && (
                                    <Button
                                      type="button"
                                      variant={
                                        selected ? "secondary" : "default"
                                      }
                                      size="sm"
                                      className="shrink-0"
                                      onClick={() =>
                                        void action("watch", {
                                          stream: selected ? "" : p.stream,
                                        })
                                      }
                                    >
                                      {selected ? (
                                        <Square aria-hidden="true" />
                                      ) : (
                                        <Play aria-hidden="true" />
                                      )}
                                      {selected ? "Parar" : "Assistir"}
                                    </Button>
                                  )}
                                </article>
                              );
                            })}
                          </div>
                        )}

                        {me.watching && (
                          <div className="mt-4 flex justify-end">
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              aria-pressed={channel.game}
                              onClick={() => void action("game")}
                            >
                              {channel.game ? (
                                <Volume2 aria-hidden="true" />
                              ) : (
                                <VolumeX aria-hidden="true" />
                              )}
                              Som da transmissão{" "}
                              {channel.game ? "ativo" : "desativado"}
                            </Button>
                          </div>
                        )}
                      </div>
                    </section>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-0.5 text-xs text-muted-foreground">
                    <span className="min-w-0 break-words tabular-nums">
                      {metricsSummary}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        void invoke("open_metrics").catch((e) =>
                          setError(String(e)),
                        )
                      }
                    >
                      <Gauge aria-hidden="true" />
                      Abrir métricas
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border/80 bg-muted/10 p-8 text-center">
                  <span
                    aria-hidden="true"
                    className="grid size-11 place-items-center rounded-xl border border-border bg-card text-primary"
                  >
                    {joining ? (
                      <LoaderCircle className="size-5 animate-spin" />
                    ) : (
                      <Volume2 className="size-5" />
                    )}
                  </span>
                  <h2 className="text-base font-semibold">
                    {joining
                      ? `Conectando a ${target?.name ?? "canal"}…`
                      : "Escolha um canal"}
                  </h2>
                  <p className="max-w-xs text-sm leading-6 text-muted-foreground text-pretty">
                    Entre num canal de voz para conversar ou abra um canal de
                    texto para trocar mensagens.
                  </p>
                  {joining && (
                    <ShellPortal slot="call">
                      <CallPanel
                        channel={target?.name ?? ""}
                        server={target?.server ?? ""}
                        status="connecting"
                        micEnabled
                        deafened={false}
                        micBusy
                        deafBusy
                        onToggleMic={() => undefined}
                        onToggleDeafen={() => undefined}
                        onLeave={leaveRoom}
                      />
                    </ShellPortal>
                  )}
                </div>
              )}
            </main>
          </ServerShell>
        ) : (
          <main
            id="conteudo"
            className="flex w-full flex-1 flex-col items-center justify-center gap-4 px-4 py-6 sm:px-6"
            tabIndex={-1}
          >
            {update && !joining && (
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/10 px-4 py-3 text-sm sm:mx-4"
                role="status"
              >
                <span className="flex min-w-0 items-start gap-2">
                  <Download
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-primary"
                  />
                  <span>
                    {updating
                      ? `Baixando a versão ${update}. O aplicativo vai reabrir sozinho.`
                      : `Versão ${update} disponível.`}
                  </span>
                </span>
                <Button
                  type="button"
                  size="sm"
                  disabled={updating}
                  onClick={() => void install()}
                  className="shrink-0"
                >
                  {updating && (
                    <LoaderCircle aria-hidden="true" className="animate-spin" />
                  )}
                  {updating ? "Atualizando…" : "Atualizar"}
                </Button>
              </div>
            )}

            {notice && <Notice message={notice} />}
            {user === undefined ? (
              <p
                role="status"
                className="flex items-center gap-2 text-sm text-muted-foreground"
              >
                <LoaderCircle
                  aria-hidden="true"
                  className="size-4 animate-spin"
                />
                Verificando sessão…
              </p>
            ) : (
              <form
                onSubmit={login}
                className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-card/80 p-6 shadow-[0_28px_80px_-48px_rgb(0_0_0_/_0.95)] sm:p-7"
              >
                <div className="space-y-1.5">
                  <h1 className="text-2xl font-semibold tracking-tight">
                    Entrar
                  </h1>
                  <p className="text-sm leading-5 text-muted-foreground">
                    Use sua conta do Call Me Baby.
                  </p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="desktop-login">
                    E-mail ou nome de usuário
                  </Label>
                  <Input
                    id="desktop-login"
                    name="login"
                    autoComplete="username"
                    spellCheck={false}
                    required
                    className="h-9"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="desktop-password">Senha</Label>
                  <Input
                    id="desktop-password"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    required
                    className="h-9"
                  />
                </div>
                <div className="flex items-start gap-2.5 pt-1">
                  <Checkbox id="remember" name="remember" />
                  <Label
                    htmlFor="remember"
                    className="text-sm font-normal leading-snug text-muted-foreground"
                  >
                    Manter sessão neste computador
                  </Label>
                </div>
                <Button
                  type="submit"
                  className="h-10 w-full shadow-sm"
                  disabled={busy}
                >
                  {busy && (
                    <LoaderCircle aria-hidden="true" className="animate-spin" />
                  )}
                  {busy ? "Entrando…" : "Entrar"}
                  {!busy && <ChevronRight aria-hidden="true" />}
                </Button>
              </form>
            )}
          </main>
        )}
      </div>
    </TooltipProvider>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
