import {
  Fragment,
  KeyboardEvent,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Hash,
  LoaderCircle,
  Reply as ReplyIcon,
  SendHorizontal,
  SmilePlus,
  TriangleAlert,
  X,
} from "lucide-react";
import type { Request } from "@/components/ServerShell";
import { UserAvatar } from "@/components/UserAvatar";
import { Button } from "@/components/ui/button";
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

// Compartilhado entre o app web e o desktop.

export type Message = {
  id: number;
  author: { id: number | null; name: string };
  body: string;
  createdAt: string;
  revision: number;
  replyTo: { id: number; author: string; body: string } | null;
  reactions: { emoji: string; count: number; mine: boolean }[];
};
type Messages = { messages: Message[]; revision: number; more: boolean };

const QUICK = ["👍", "❤️", "😂", "😮", "😢", "🙏", "🔥", "🎉"];
// Mensagens da mesma pessoa com até 5 minutos de intervalo formam um grupo.
const GROUP_MS = 5 * 60 * 1000;
const MAX = 4000;
const plugins = [remarkGfm];

const NAME_COLORS = [
  "text-sky-400",
  "text-amber-400",
  "text-emerald-400",
  "text-pink-400",
  "text-violet-400",
  "text-orange-400",
  "text-teal-400",
];
function nameColor(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) >>> 0;
  return NAME_COLORS[h % NAME_COLORS.length];
}

const time = new Intl.DateTimeFormat("pt-BR", {
  hour: "2-digit",
  minute: "2-digit",
});
const fullDate = new Intl.DateTimeFormat("pt-BR", {
  day: "numeric",
  month: "long",
  year: "numeric",
});
function dayLabel(date: Date) {
  const today = new Date();
  const start = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((start(today) - start(date)) / 86_400_000);
  if (diff === 0) return "Hoje";
  if (diff === 1) return "Ontem";
  return fullDate.format(date);
}

/** Texto curto, sem marcações, para citações e respostas. */
export function excerpt(body: string, size = 140) {
  const plain = body
    .replace(/```[\s\S]*?```/g, " código ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_~`>#|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > size ? plain.slice(0, size - 1) + "…" : plain;
}

function merge(list: Message[], incoming: Message[]) {
  const byId = new Map(list.map((m) => [m.id, m]));
  for (const m of incoming) {
    const old = byId.get(m.id);
    if (!old || old.revision <= m.revision) byId.set(m.id, m);
  }
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

const MessageBody = memo(function MessageBody({
  body,
  own,
  openLink,
}: {
  body: string;
  own: boolean;
  openLink?: (url: string) => void;
}) {
  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) => (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            if (!openLink || !href) return;
            e.preventDefault();
            openLink(href);
          }}
          className="font-medium underline underline-offset-2 break-all"
        >
          {children}
        </a>
      ),
      // Sem anexos: imagens viram um link para o endereço.
      img: ({ src, alt }) =>
        typeof src === "string" ? (
          <a
            href={src}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if (!openLink) return;
              e.preventDefault();
              openLink(src);
            }}
            className="underline underline-offset-2 break-all"
          >
            {alt || src}
          </a>
        ) : null,
      h1: ({ children }) => <p className="text-base font-bold">{children}</p>,
      h2: ({ children }) => <p className="font-bold">{children}</p>,
      h3: ({ children }) => <p className="font-semibold">{children}</p>,
      h4: ({ children }) => <p className="font-semibold">{children}</p>,
      h5: ({ children }) => <p className="font-semibold">{children}</p>,
      h6: ({ children }) => <p className="font-semibold">{children}</p>,
      hr: () => <hr className="my-2 border-current/20" />,
    }),
    [openLink],
  );
  return (
    <div
      className={cn(
        "min-w-0 text-[14px] leading-[1.45] break-words",
        "[&_p]:whitespace-pre-wrap [&>*+*]:mt-1.5",
        "[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_li+li]:mt-0.5",
        "[&_blockquote]:border-l-2 [&_blockquote]:border-current/40 [&_blockquote]:pl-2.5 [&_blockquote]:opacity-85",
        "[&_code]:rounded [&_code]:px-1 [&_code]:py-px [&_code]:font-mono [&_code]:text-[12.5px]",
        "[&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:p-2.5 [&_pre_code]:bg-transparent [&_pre_code]:p-0",
        "[&_table]:text-xs [&_td]:border [&_td]:border-current/20 [&_td]:px-1.5 [&_th]:border [&_th]:border-current/20 [&_th]:px-1.5",
        own
          ? "[&_code]:bg-black/15 [&_pre]:bg-black/20"
          : "[&_code]:bg-black/25 [&_pre]:bg-black/30",
      )}
    >
      <Markdown remarkPlugins={plugins} components={components}>
        {body}
      </Markdown>
    </div>
  );
});

function ReactionPicker({
  onPick,
  align,
}: {
  onPick: (emoji: string) => void;
  align: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Reagir"
              className="text-muted-foreground hover:text-foreground"
            >
              <SmilePlus aria-hidden="true" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          Reagir
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        align={align}
        sideOffset={6}
        className="w-auto flex-row gap-0.5 rounded-full p-1"
        aria-label="Escolher reação"
      >
        {QUICK.map((emoji) => (
          <button
            key={emoji}
            type="button"
            aria-label={`Reagir com ${emoji}`}
            onClick={() => {
              onPick(emoji);
              setOpen(false);
            }}
            className="grid size-9 place-items-center rounded-full text-xl outline-none transition-transform hover:scale-125 hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:hover:scale-100"
          >
            {emoji}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

export function TextChannel({
  request,
  server,
  channel,
  username,
  openLink,
}: {
  request: Request;
  server: { id: number; name: string };
  channel: { id: number; name: string };
  /** Conta atual, para alinhar as próprias mensagens à direita. */
  username: string;
  /** No desktop os links abrem no navegador do sistema. */
  openLink?: (url: string) => void;
}) {
  const base = `/servers/${server.id}/channels/${channel.id}/messages`;
  const [messages, setMessages] = useState<Message[]>();
  const [more, setMore] = useState(false);
  const [older, setOlder] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [reply, setReply] = useState<Message | null>(null);
  const [sending, setSending] = useState(false);
  const [flash, setFlash] = useState<number | null>(null);
  const revision = useRef(0);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // Mantém a posição: no fim ao chegar mensagem nova, no mesmo lugar ao carregar antigas.
  const anchor = useRef<{ bottom: boolean; height: number }>({
    bottom: true,
    height: 0,
  });
  const me = username.toLowerCase();

  const remember = () => {
    const el = list.current;
    if (!el) return;
    anchor.current = {
      bottom: el.scrollHeight - el.scrollTop - el.clientHeight < 120,
      height: el.scrollHeight,
    };
  };

  const apply = useCallback((page: Messages) => {
    remember();
    revision.current = Math.max(revision.current, page.revision);
    if (page.messages.length === 0) return;
    setMessages((old) => merge(old ?? [], page.messages));
  }, []);

  // Histórico inicial e depois espera por mudanças (long polling).
  useEffect(() => {
    let alive = true;
    revision.current = 0;
    setMessages(undefined);
    setError("");
    setReply(null);
    (async () => {
      try {
        const page = await request<Messages>("GET", base);
        if (!alive) return;
        anchor.current = { bottom: true, height: 0 };
        revision.current = page.revision;
        setMessages(page.messages);
        setMore(page.more);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
        return;
      }
      while (alive) {
        try {
          const page = await request<Messages>(
            "GET",
            `${base}/changes?since=${revision.current}&wait=1`,
          );
          if (alive) {
            apply(page);
            setError("");
          }
        } catch (e) {
          if (!alive) return;
          setError(e instanceof Error ? e.message : String(e));
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [request, base, apply]);

  useLayoutEffect(() => {
    const el = list.current;
    if (!el || !messages) return;
    if (anchor.current.bottom) el.scrollTop = el.scrollHeight;
    else el.scrollTop += el.scrollHeight - anchor.current.height;
  }, [messages]);

  async function loadOlder() {
    if (!messages?.length || older || !more) return;
    setOlder(true);
    try {
      const page = await request<Messages>(
        "GET",
        `${base}?before=${messages[0].id}`,
      );
      remember();
      anchor.current.bottom = false;
      setMessages((old) => merge(old ?? [], page.messages));
      setMore(page.more);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setOlder(false);
    }
  }

  async function send() {
    const body = draft.trim();
    if (!body || sending || body.length > MAX) return;
    setSending(true);
    setError("");
    try {
      const sent = await request<Message>("POST", base, {
        body,
        replyTo: reply?.id ?? null,
      });
      anchor.current = { bottom: true, height: 0 };
      setMessages((old) => merge(old ?? [], [sent]));
      setDraft("");
      setReply(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
      input.current?.focus();
    }
  }

  async function react(m: Message, emoji: string) {
    const mine = m.reactions.find((r) => r.emoji === emoji)?.mine ?? false;
    // Mostra na hora; a resposta do servidor chega pelas mudanças.
    remember();
    setMessages((old) =>
      old?.map((x) => {
        if (x.id !== m.id) return x;
        const reactions = x.reactions
          .map((r) =>
            r.emoji === emoji
              ? { ...r, count: r.count + (mine ? -1 : 1), mine: !mine }
              : r,
          )
          .filter((r) => r.count > 0);
        if (!mine && !reactions.some((r) => r.emoji === emoji))
          reactions.push({ emoji, count: 1, mine: true });
        return { ...x, reactions };
      }),
    );
    try {
      await request("POST", `${base}/${m.id}/reactions`, {
        emoji,
        add: !mine,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  function jump(id: number) {
    const el = document.getElementById(`mensagem-${id}`);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    setFlash(id);
    setTimeout(() => setFlash((f) => (f === id ? null : f)), 1600);
  }

  function startReply(m: Message) {
    setReply(m);
    input.current?.focus();
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
    if (e.key === "Escape" && reply) setReply(null);
  }

  // Ajusta a altura da caixa de texto ao conteúdo, até 8 linhas.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight + 2, 180) + "px";
    el.style.overflowY = el.scrollHeight + 2 > 180 ? "auto" : "hidden";
  }, [draft]);

  const rows = (messages ?? []).map((m, i, all) => {
    const prev = all[i - 1];
    const next = all[i + 1];
    const at = new Date(m.createdAt);
    const sameAuthor = (a?: Message, b?: Message) =>
      Boolean(
        a &&
        b &&
        a.author.name === b.author.name &&
        Math.abs(
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
        ) < GROUP_MS &&
        dayLabel(new Date(a.createdAt)) === dayLabel(new Date(b.createdAt)),
      );
    return {
      m,
      at,
      own: m.author.name.toLowerCase() === me,
      day: !prev || dayLabel(new Date(prev.createdAt)) !== dayLabel(at),
      first: !sameAuthor(prev, m),
      last: !sameAuthor(m, next),
    };
  });

  return (
    <section
      aria-label={`Canal de texto ${channel.name}`}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card/70 shadow-sm"
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-border/70 px-4 py-3">
        <Hash aria-hidden="true" className="size-4 text-muted-foreground" />
        <h1 className="min-w-0 truncate text-base font-semibold">
          {channel.name}
        </h1>
        <span className="truncate text-xs text-muted-foreground">
          {server.name}
        </span>
      </header>

      <div
        ref={list}
        onScroll={(e) => {
          if (e.currentTarget.scrollTop < 80) void loadOlder();
        }}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-5"
        role="log"
        aria-live="polite"
        aria-label="Mensagens"
      >
        {messages === undefined ? (
          error ? null : (
            <div className="grid h-full place-items-center">
              <LoaderCircle
                aria-label="Carregando mensagens"
                className="size-5 animate-spin text-muted-foreground"
              />
            </div>
          )
        ) : messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <span className="grid size-11 place-items-center rounded-xl border border-border bg-background/50 text-primary">
              <Hash aria-hidden="true" className="size-5" />
            </span>
            <p className="text-sm font-medium">
              Comece a conversa em #{channel.name}
            </p>
            <p className="max-w-xs text-xs leading-5 text-muted-foreground">
              Mensagens aceitam Markdown: **negrito**, _itálico_, `código`,
              listas e links.
            </p>
          </div>
        ) : (
          <ol className="flex flex-col">
            {more && (
              <li className="flex justify-center pb-3">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={older}
                  onClick={() => void loadOlder()}
                >
                  {older && (
                    <LoaderCircle aria-hidden="true" className="animate-spin" />
                  )}
                  Carregar mensagens anteriores
                </Button>
              </li>
            )}
            {rows.map(({ m, at, own, day, first, last }) => (
              <Fragment key={m.id}>
                {day && (
                  <li className="sticky top-0 z-10 flex justify-center py-2">
                    <span className="rounded-full border border-border/70 bg-background/90 px-3 py-0.5 text-[11px] font-medium text-muted-foreground shadow-sm backdrop-blur">
                      {dayLabel(at)}
                    </span>
                  </li>
                )}
                <li
                  id={`mensagem-${m.id}`}
                  className={cn(
                    "group/message flex items-end gap-2",
                    own ? "flex-row-reverse" : "flex-row",
                    first ? "mt-3" : "mt-0.5",
                    m.reactions.length > 0 && "mb-4",
                  )}
                >
                  {!own &&
                    (last ? (
                      <UserAvatar
                        name={m.author.name || "?"}
                        className="size-7 shrink-0"
                      />
                    ) : (
                      <span aria-hidden="true" className="w-7 shrink-0" />
                    ))}
                  <div
                    className={cn(
                      "relative flex max-w-[min(34rem,78%)] min-w-0 flex-col",
                      own ? "items-end" : "items-start",
                    )}
                  >
                    {!own && first && (
                      <span
                        className={cn(
                          "mb-0.5 px-3 text-xs font-semibold",
                          m.author.id === null
                            ? "text-muted-foreground"
                            : nameColor(m.author.name),
                        )}
                      >
                        {m.author.name || "Conta removida"}
                      </span>
                    )}
                    <div
                      className={cn(
                        "relative min-w-0 rounded-2xl px-3 py-1.5 shadow-sm transition-[box-shadow,background-color] duration-500",
                        own
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-foreground",
                        own
                          ? cn(
                              !first && "rounded-tr-md",
                              !last && "rounded-br-md",
                            )
                          : cn(
                              !first && "rounded-tl-md",
                              !last && "rounded-bl-md",
                            ),
                        flash === m.id && "ring-3 ring-ring/70",
                      )}
                    >
                      {m.replyTo && (
                        <button
                          type="button"
                          onClick={() => jump(m.replyTo!.id)}
                          className={cn(
                            "-mx-1 mt-0.5 mb-1 block w-[calc(100%+0.5rem)] min-w-40 rounded-lg border-l-3 px-2 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
                            own
                              ? "border-primary-foreground/60 bg-black/10"
                              : "border-primary bg-black/20",
                          )}
                          aria-label={`Ir para a mensagem de ${m.replyTo.author || "conta removida"}`}
                        >
                          <span className="block truncate text-xs font-semibold">
                            {m.replyTo.author || "Conta removida"}
                          </span>
                          <span className="line-clamp-2 text-xs opacity-80">
                            {excerpt(m.replyTo.body) || "Mensagem indisponível"}
                          </span>
                        </button>
                      )}
                      <div className="flex flex-wrap items-end gap-x-2">
                        <MessageBody
                          body={m.body}
                          own={own}
                          openLink={openLink}
                        />
                        <time
                          dateTime={m.createdAt}
                          title={fullDate.format(at) + " às " + time.format(at)}
                          className={cn(
                            "ml-auto translate-y-0.5 text-[10.5px] tabular-nums",
                            own
                              ? "text-primary-foreground/70"
                              : "text-muted-foreground",
                          )}
                        >
                          {time.format(at)}
                        </time>
                      </div>
                    </div>
                    {m.reactions.length > 0 && (
                      <div
                        className={cn(
                          "absolute -bottom-3.5 z-[1] flex flex-wrap gap-1",
                          own ? "right-12" : "left-3",
                        )}
                      >
                        {m.reactions.map((r) => (
                          <button
                            key={r.emoji}
                            type="button"
                            onClick={() => void react(m, r.emoji)}
                            aria-pressed={r.mine}
                            aria-label={`${r.emoji} ${r.count}, ${r.mine ? "remover sua reação" : "reagir também"}`}
                            className={cn(
                              "flex h-6 items-center gap-1 rounded-full border px-1.5 text-[13px] leading-none shadow-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60",
                              r.mine
                                ? "border-primary/70 bg-primary/20"
                                : "border-border bg-card hover:bg-muted",
                            )}
                          >
                            <span>{r.emoji}</span>
                            {r.count > 1 && (
                              <span className="text-[11px] font-medium tabular-nums text-foreground">
                                {r.count}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div
                    className={cn(
                      "flex shrink-0 items-center self-center opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100",
                      own ? "flex-row-reverse" : "flex-row",
                    )}
                  >
                    <ReactionPicker
                      align={own ? "end" : "start"}
                      onPick={(emoji) => void react(m, emoji)}
                    />
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="Responder"
                          onClick={() => startReply(m)}
                          className="text-muted-foreground hover:text-foreground"
                        >
                          <ReplyIcon aria-hidden="true" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="top" sideOffset={6}>
                        Responder
                      </TooltipContent>
                    </Tooltip>
                  </div>
                </li>
              </Fragment>
            ))}
          </ol>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="mx-3 mb-2 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          <TriangleAlert
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0"
          />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}

      <form
        className="shrink-0 border-t border-border/70 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {reply && (
          <div className="mb-2 flex items-start gap-2 rounded-lg border-l-3 border-primary bg-muted/50 py-1.5 pr-1.5 pl-2.5">
            <ReplyIcon
              aria-hidden="true"
              className="mt-0.5 size-3.5 shrink-0 text-primary"
            />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold">
                Respondendo a {reply.author.name || "conta removida"}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {excerpt(reply.body)}
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Cancelar resposta"
              onClick={() => setReply(null)}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        )}
        <div className="flex items-end gap-2">
          <textarea
            ref={input}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKey}
            rows={1}
            maxLength={MAX}
            placeholder={`Mensagem em #${channel.name}`}
            aria-label={`Mensagem em #${channel.name}`}
            aria-describedby="composer-hint"
            className="max-h-45 min-h-10 flex-1 resize-none rounded-2xl border border-input bg-background/60 px-3.5 py-2.5 text-sm leading-5 outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="submit"
                size="icon"
                aria-label="Enviar mensagem"
                disabled={!draft.trim() || sending}
                className="size-10 shrink-0 rounded-full"
              >
                {sending ? (
                  <LoaderCircle aria-hidden="true" className="animate-spin" />
                ) : (
                  <SendHorizontal aria-hidden="true" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>
              Enviar
            </TooltipContent>
          </Tooltip>
        </div>
        <p
          id="composer-hint"
          className="mt-1.5 flex justify-between gap-2 px-1 text-[11px] text-muted-foreground"
        >
          <span>Enter envia · Shift+Enter quebra a linha · Markdown</span>
          {draft.length > MAX - 400 && (
            <span className="tabular-nums">
              {draft.length}/{MAX}
            </span>
          )}
        </p>
      </form>
    </section>
  );
}
