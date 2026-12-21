import {
  createContext,
  FormEvent,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Compass,
  FolderPlus,
  Globe,
  Hash,
  LoaderCircle,
  LogOut,
  Pencil,
  Plus,
  Server as ServerIcon,
  Settings,
  Trash2,
  TriangleAlert,
  UserPlus,
  Volume2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ChannelPeople } from "@/components/CallDock";
import { primeSounds } from "@/components/sounds";
import { cn } from "@/lib/utils";

// Compartilhado entre o app web e o desktop: cada um fornece o próprio request.
export type Request = <T>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: object,
) => Promise<T>;

export type ServerSummary = {
  id: number;
  name: string;
  slug: string;
  admin: boolean;
  /** Qualquer conta pode entrar. */
  public: boolean;
};
export type PublicServer = {
  id: number;
  name: string;
  slug: string;
  members: number;
};
export type Category = { id: number; name: string };
export type VoiceChannel = {
  id: number;
  serverId: number;
  categoryId: number | null;
  name: string;
  kind: "voice" | "text";
  /** Quem está no canal de voz; vem só no detalhe do servidor. */
  people?: Person[];
};
export type Person = { id: string; name: string; sharing: boolean };
export type ServerDetail = ServerSummary & {
  categories: Category[];
  channels: VoiceChannel[];
};
export type JoinTarget = {
  id: number;
  name: string;
  server: string;
  slug: string;
};

// Encaixes que a chamada ativa preenche: as pessoas sob o canal e as ações
// acima do card da conta.
type Slot = "people" | "call";
const Slots = createContext<Record<Slot, HTMLElement | null>>({
  people: null,
  call: null,
});
export function ShellPortal({
  slot,
  children,
}: {
  slot: Slot;
  children: ReactNode;
}) {
  const target = useContext(Slots)[slot];
  return target ? createPortal(children, target) : null;
}

// Tira a moldura dos cards de dentro da doca, que desenha a própria.
const bare =
  "*:data-[slot=card]:rounded-none *:data-[slot=card]:border-0 *:data-[slot=card]:bg-transparent *:data-[slot=card]:shadow-none *:data-[slot=card]:ring-0";
const DOCK_MS = 300;

/**
 * Card da conta com as ações da chamada. Ao entrar, as ações aparecem acima
 * do card e depois os dois se unem; ao sair, separam-se e as ações recolhem.
 */
function Dock({
  slot,
  setSlot,
  children,
}: {
  slot: HTMLElement | null;
  setSlot: (el: HTMLElement | null) => void;
  children: ReactNode;
}) {
  const [stage, setStage] = useState<"closed" | "open" | "merged">("closed");
  // Guarda o último conteúdo da chamada para ele recolher em vez de sumir.
  const ghost = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!slot) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = (removed: Node[]) => {
      clearTimeout(timer);
      if (slot.childNodes.length) {
        ghost.current?.replaceChildren();
        setStage((s) => (s === "closed" ? "open" : s));
        timer = setTimeout(() => setStage("merged"), DOCK_MS);
      } else {
        if (removed.length) ghost.current?.replaceChildren(...removed);
        setStage((s) => (s === "closed" ? s : "open"));
        timer = setTimeout(() => {
          setStage("closed");
          timer = setTimeout(() => ghost.current?.replaceChildren(), DOCK_MS);
        }, DOCK_MS);
      }
    };
    const observer = new MutationObserver((records) =>
      update(records.flatMap((r) => [...r.removedNodes])),
    );
    observer.observe(slot, { childList: true });
    if (slot.childNodes.length) update([]);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [slot]);
  const open = stage !== "closed";
  const merged = stage === "merged";
  return (
    <div
      className="flex flex-col border-t border-sidebar-border bg-card/50"
      data-stage={stage}
    >
      <div
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-300 ease-out",
          open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          {/* A divisória some quando as ações se unem ao card da conta. */}
          <div
            className={cn(
              "border-b transition-[border-color,background-color] duration-300 ease-out",
              merged
                ? "border-transparent bg-transparent"
                : "border-sidebar-border bg-card/60",
            )}
          >
            <div ref={setSlot} className={bare} />
            <div ref={ghost} className={bare} aria-hidden="true" inert />
          </div>
        </div>
      </div>
      <div className={bare}>{children}</div>
    </div>
  );
}

/** Intervalo da atualização de quem está em cada canal. */
const PRESENCE_MS = 5000;

type Modal =
  | { kind: "server-new" }
  | { kind: "server-edit" }
  | { kind: "server-delete" }
  | { kind: "server-leave" }
  | { kind: "explore" }
  | { kind: "invite" }
  | { kind: "category-new" }
  | { kind: "category-edit"; category: Category }
  | { kind: "category-delete"; category: Category }
  | { kind: "channel-new"; category: number | null }
  | { kind: "channel-edit"; channel: VoiceChannel }
  | { kind: "channel-delete"; channel: VoiceChannel };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]?.toUpperCase())
    .join("");

function Action({
  label,
  onClick,
  children,
  className,
  side = "top",
  variant = "ghost",
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  className?: string;
  side?: "top" | "right" | "bottom";
  variant?: "ghost" | "outline";
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={variant}
          size={variant === "outline" ? "icon-lg" : "icon-xs"}
          aria-label={label}
          onClick={onClick}
          className={cn(
            "text-muted-foreground hover:text-foreground",
            className,
          )}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side={side} sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

function useSubmit(run: (data: FormData) => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await run(new FormData(e.currentTarget));
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, submit };
}

function NameDialog({
  title,
  description,
  label,
  initial = "",
  action,
  categories,
  category,
  publicFlag,
  kindChoice,
  submit,
}: {
  title: string;
  description?: string;
  label: string;
  initial?: string;
  action: string;
  /** Mostra a escolha de categoria quando definido. */
  categories?: Category[];
  category?: number | null;
  /** Mostra a opção de servidor público quando definido. */
  publicFlag?: boolean;
  /** Mostra a escolha entre canal de voz e de texto. */
  kindChoice?: boolean;
  submit: (
    name: string,
    category: number | null,
    isPublic: boolean,
    kind: VoiceChannel["kind"],
  ) => Promise<void>;
}) {
  const [isPublic, setPublic] = useState(Boolean(publicFlag));
  const [kind, setKind] = useState<VoiceChannel["kind"]>("voice");
  const form = useSubmit(async (data) => {
    const raw = String(data.get("category") ?? "");
    await submit(
      String(data.get("name") ?? ""),
      raw ? Number(raw) : null,
      isPublic,
      kind,
    );
  });
  return (
    <form onSubmit={form.submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      {kindChoice && (
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">Tipo</legend>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ["voice", "Voz", "Chamada e transmissões", Volume2],
                ["text", "Texto", "Mensagens com Markdown", Hash],
              ] as const
            ).map(([value, title, hint, Icon]) => (
              <label
                key={value}
                className={cn(
                  "flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                  kind === value
                    ? "border-primary/60 bg-primary/10"
                    : "border-border/70 bg-muted/20 hover:bg-muted/40",
                )}
              >
                <input
                  type="radio"
                  name="kind"
                  value={value}
                  checked={kind === value}
                  onChange={() => setKind(value)}
                  className="sr-only"
                />
                <Icon
                  aria-hidden="true"
                  className="mt-0.5 size-4 text-primary"
                />
                <span className="grid gap-0.5">
                  <span className="text-sm font-medium">{title}</span>
                  <span className="text-xs text-muted-foreground">{hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="grid gap-2">
        <Label htmlFor="dialog-name">{label}</Label>
        <Input
          id="dialog-name"
          name="name"
          defaultValue={initial}
          maxLength={64}
          required
          autoFocus
          autoComplete="off"
          className="h-9"
        />
      </div>
      {categories && categories.length > 0 && (
        <div className="grid gap-2">
          <Label htmlFor="dialog-category">Categoria</Label>
          <NativeSelect
            id="dialog-category"
            name="category"
            defaultValue={category == null ? "" : String(category)}
            className="w-full"
          >
            <NativeSelectOption value="">Sem categoria</NativeSelectOption>
            {categories.map((c) => (
              <NativeSelectOption key={c.id} value={String(c.id)}>
                {c.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      )}
      {publicFlag !== undefined && (
        <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-muted/20 p-3">
          <Checkbox
            checked={isPublic}
            onCheckedChange={(checked) => setPublic(checked === true)}
            aria-describedby="dialog-public-hint"
            className="mt-0.5"
          />
          <span className="grid gap-1">
            <span className="text-sm font-medium">Servidor público</span>
            <span
              id="dialog-public-hint"
              className="text-xs leading-5 text-muted-foreground"
            >
              Qualquer pessoa do Call Me Baby encontra e entra no servidor.
              Privado, ele só aparece para quem já participa.
            </span>
          </span>
        </label>
      )}
      {form.error && (
        <p role="alert" className="text-sm text-destructive">
          {form.error}
        </p>
      )}
      <DialogFooter>
        <Button type="submit" disabled={form.busy}>
          {form.busy && (
            <LoaderCircle aria-hidden="true" className="animate-spin" />
          )}
          {action}
        </Button>
      </DialogFooter>
    </form>
  );
}

function ExploreDialog({
  request,
  joined,
}: {
  request: Request;
  joined: (server: ServerSummary) => Promise<void>;
}) {
  const [list, setList] = useState<PublicServer[]>();
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    request<PublicServer[]>("GET", "/servers/public")
      .then(setList)
      .catch((e) => {
        setError(message(e));
        setList([]);
      });
  }, [request]);
  async function join(id: number) {
    setBusy(id);
    setError("");
    try {
      await joined(await request<ServerSummary>("POST", `/servers/${id}/join`));
    } catch (e) {
      setError(message(e));
      setBusy(null);
    }
  }
  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Explorar servidores</DialogTitle>
        <DialogDescription>
          Servidores públicos em que você ainda não entrou.
        </DialogDescription>
      </DialogHeader>
      {list === undefined ? (
        <LoaderCircle
          aria-label="Carregando servidores públicos"
          className="mx-auto my-4 size-5 animate-spin text-muted-foreground"
        />
      ) : list.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/80 px-4 py-6 text-center text-sm text-muted-foreground">
          Nenhum servidor público novo por enquanto.
        </p>
      ) : (
        <ul className="grid max-h-80 gap-1.5 overflow-y-auto">
          {list.map((s) => (
            <li
              key={s.id}
              className="flex items-center gap-3 rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5"
            >
              <span
                aria-hidden="true"
                className="grid size-9 shrink-0 place-items-center rounded-xl bg-muted text-xs font-semibold"
              >
                {initials(s.name) || <ServerIcon className="size-4" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {s.name}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {s.members} {s.members === 1 ? "membro" : "membros"}
                </span>
              </span>
              <Button
                type="button"
                size="sm"
                disabled={busy !== null}
                onClick={() => void join(s.id)}
                aria-label={`Entrar no servidor ${s.name}`}
              >
                {busy === s.id && (
                  <LoaderCircle aria-hidden="true" className="animate-spin" />
                )}
                Entrar
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function LeaveDialog({
  name,
  submit,
}: {
  name: string;
  submit: () => Promise<void>;
}) {
  const form = useSubmit(submit);
  return (
    <form onSubmit={form.submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Sair do servidor</DialogTitle>
        <DialogDescription>
          Você deixa de ver {name}. Se ele for público, dá para entrar de novo
          em Explorar servidores.
        </DialogDescription>
      </DialogHeader>
      {form.error && (
        <p role="alert" className="text-sm text-destructive">
          {form.error}
        </p>
      )}
      <DialogFooter>
        <Button type="submit" variant="destructive" disabled={form.busy}>
          {form.busy && (
            <LoaderCircle aria-hidden="true" className="animate-spin" />
          )}
          Sair do servidor
        </Button>
      </DialogFooter>
    </form>
  );
}

function DeleteDialog({
  title,
  name,
  consequence,
  submit,
}: {
  title: string;
  name: string;
  consequence: string;
  submit: () => Promise<void>;
}) {
  const [typed, setTyped] = useState("");
  const form = useSubmit(submit);
  return (
    <form onSubmit={form.submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {consequence} Esta ação não pode ser desfeita.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor="dialog-confirm" className="block leading-5">
          Digite{" "}
          <strong className="font-semibold text-foreground">{name}</strong> para
          confirmar
        </Label>
        <Input
          id="dialog-confirm"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          className="h-9"
        />
      </div>
      {form.error && (
        <p role="alert" className="text-sm text-destructive">
          {form.error}
        </p>
      )}
      <DialogFooter>
        <Button
          type="submit"
          variant="destructive"
          disabled={form.busy || typed.trim() !== name}
        >
          {form.busy && (
            <LoaderCircle aria-hidden="true" className="animate-spin" />
          )}
          Excluir
        </Button>
      </DialogFooter>
    </form>
  );
}

export function ServerShell({
  request,
  selected,
  onSelect,
  activeChannel,
  joining,
  onJoin,
  text,
  onSelectText,
  renderText,
  account,
  invite,
  children,
}: {
  request: Request;
  /** Slug do servidor aberto; null escolhe o primeiro disponível. */
  selected: string | null;
  onSelect: (slug: string | null, replace?: boolean) => void;
  /** Canal com chamada ativa, destacado na lista. */
  activeChannel?: number | null;
  /** Canal em conexão, para desabilitar outras entradas. */
  joining?: number | null;
  onJoin: (target: JoinTarget) => void;
  /** Canal de texto aberto no centro; a chamada continua na doca. */
  text?: number | null;
  onSelectText: (id: number | null) => void;
  renderText: (open: {
    server: { id: number; name: string };
    channel: { id: number; name: string };
  }) => ReactNode;
  account: ReactNode;
  /** Conteúdo do modal de convites; omitido para quem não pode convidar. */
  invite?: ReactNode;
  children: ReactNode;
}) {
  const [servers, setServers] = useState<ServerSummary[]>();
  const [detail, setDetail] = useState<ServerDetail>();
  const [modal, setModal] = useState<Modal | null>(null);
  const [error, setError] = useState("");
  const [peopleSlot, setPeopleSlot] = useState<HTMLElement | null>(null);
  const [callSlot, setCallSlot] = useState<HTMLElement | null>(null);

  const loadList = useCallback(async () => {
    try {
      const list = await request<ServerSummary[]>("GET", "/servers");
      setServers(list);
      return list;
    } catch (e) {
      setError(message(e));
      setServers((old) => old ?? []);
      return undefined;
    }
  }, [request]);
  useEffect(() => {
    void loadList();
  }, [loadList]);

  const current = servers?.find((s) => s.slug === selected);
  // Lembra o servidor aberto para segui-lo quando o slug muda ao renomear.
  const lastId = useRef<number | null>(null);
  if (current) lastId.current = current.id;
  // Sem servidor escolhido, ou com endereço desconhecido, abre o mesmo
  // servidor com o slug novo ou, se ele não existe mais, o primeiro.
  useEffect(() => {
    if (!servers || current) return;
    const same = servers.find((s) => s.id === lastId.current);
    const fallback = (same ?? servers[0])?.slug ?? null;
    if (fallback !== selected) onSelect(fallback, true);
  }, [servers, current, selected, onSelect]);

  const currentId = current?.id;
  const loadDetail = useCallback(
    async (id: number) => {
      try {
        setDetail(await request<ServerDetail>("GET", `/servers/${id}`));
      } catch (e) {
        setError(message(e));
        setDetail(undefined);
        void loadList();
      }
    },
    [request, loadList],
  );
  useEffect(() => {
    setDetail(undefined);
    if (currentId !== undefined) void loadDetail(currentId);
  }, [currentId, loadDetail]);
  // Atualiza a presença em silêncio; falhas de rede aparecem nas ações.
  useEffect(() => {
    if (currentId === undefined) return;
    let stop = false;
    const poll = async () => {
      if (document.hidden) return;
      try {
        const next = await request<ServerDetail>(
          "GET",
          `/servers/${currentId}`,
        );
        if (!stop) setDetail((old) => (old?.id === next.id ? next : old));
      } catch {
        // A próxima rodada tenta de novo.
      }
    };
    const timer = setInterval(() => void poll(), PRESENCE_MS);
    // Entrar ou sair de um canal muda a lista logo em seguida.
    const soon = setTimeout(() => void poll(), 1500);
    return () => {
      stop = true;
      clearInterval(timer);
      clearTimeout(soon);
    };
  }, [currentId, request, activeChannel]);

  const shown = detail && detail.id === currentId ? detail : undefined;
  const base = shown ? `/servers/${shown.id}` : "";
  const openText = shown?.channels.find(
    (c) => c.kind === "text" && c.id === text,
  );
  const admin = Boolean(shown?.admin);

  async function change(
    method: "POST" | "PATCH" | "DELETE",
    path: string,
    body?: object,
  ) {
    await request(method, path, body);
    setModal(null);
    if (currentId !== undefined) await loadDetail(currentId);
  }

  const groups: { category: Category | null; channels: VoiceChannel[] }[] =
    shown
      ? [
          {
            category: null,
            channels: shown.channels.filter((c) => c.categoryId === null),
          },
          ...shown.categories.map((category) => ({
            category,
            channels: shown.channels.filter(
              (c) => c.categoryId === category.id,
            ),
          })),
        ]
      : [];

  function channelRow(ch: VoiceChannel) {
    const text = ch.kind === "text";
    // A chamada aparece no centro quando nenhum canal de texto está aberto.
    const active = text
      ? openText?.id === ch.id
      : activeChannel === ch.id && !openText;
    const inCall = !text && activeChannel === ch.id;
    return (
      <li key={ch.id}>
        <div className="group/channel relative">
          <button
            type="button"
            aria-label={
              text
                ? `Abrir ${ch.name}`
                : inCall
                  ? `Mostrar a chamada em ${ch.name}`
                  : `Entrar em ${ch.name}`
            }
            aria-current={active ? "true" : undefined}
            disabled={!text && !inCall && joining != null}
            onClick={() => {
              if (!shown) return;
              if (text) {
                onSelectText(ch.id);
                return;
              }
              onSelectText(null);
              if (inCall) return;
              primeSounds();
              onJoin({
                id: ch.id,
                name: ch.name,
                server: shown.name,
                slug: shown.slug,
              });
            }}
            className={cn(
              "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-default",
              active
                ? "bg-sidebar-accent text-sidebar-accent-foreground"
                : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
              admin && "pr-16",
            )}
          >
            {joining === ch.id ? (
              <LoaderCircle
                aria-hidden="true"
                className="size-4 shrink-0 animate-spin"
              />
            ) : text ? (
              <Hash aria-hidden="true" className="size-4 shrink-0" />
            ) : (
              <Volume2
                aria-hidden="true"
                className={cn("size-4 shrink-0", inCall && "text-success")}
              />
            )}
            <span className="min-w-0 truncate">{ch.name}</span>
          </button>
          {admin && (
            <span className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center opacity-0 transition-opacity group-hover/channel:opacity-100 group-focus-within/channel:opacity-100">
              <Action
                label="Editar canal"
                onClick={() => setModal({ kind: "channel-edit", channel: ch })}
              >
                <Pencil aria-hidden="true" />
              </Action>
              <Action
                label="Excluir canal"
                onClick={() =>
                  setModal({ kind: "channel-delete", channel: ch })
                }
                className="hover:text-destructive"
              >
                <Trash2 aria-hidden="true" />
              </Action>
            </span>
          )}
        </div>
        {text ? null : inCall ? (
          <div ref={setPeopleSlot} />
        ) : (
          <ChannelPeople
            people={(ch.people ?? []).map((p) => ({
              id: p.id,
              name: p.name,
              isSharing: p.sharing,
            }))}
          />
        )}
      </li>
    );
  }

  function modalContent(m: Modal): ReactNode {
    switch (m.kind) {
      case "server-new":
        return (
          <NameDialog
            title="Criar servidor"
            description="Você será o administrador e o único que pode alterá-lo."
            label="Nome do servidor"
            action="Criar servidor"
            publicFlag={false}
            submit={async (name, _category, isPublic) => {
              const created = await request<ServerSummary>("POST", "/servers", {
                name,
                public: isPublic,
              });
              setModal(null);
              await loadList();
              onSelect(created.slug);
            }}
          />
        );
      case "invite":
        return invite;
      case "server-edit":
        return (
          shown && (
            <NameDialog
              title="Editar servidor"
              description="O endereço do servidor acompanha o nome."
              label="Nome do servidor"
              initial={shown.name}
              action="Salvar"
              publicFlag={shown.public}
              submit={async (name, _category, isPublic) => {
                await change("PATCH", base, { name, public: isPublic });
                await loadList();
              }}
            />
          )
        );
      case "explore":
        return (
          <ExploreDialog
            request={request}
            joined={async (server) => {
              setModal(null);
              await loadList();
              onSelect(server.slug);
            }}
          />
        );
      case "server-leave":
        return (
          shown && (
            <LeaveDialog
              name={shown.name}
              submit={async () => {
                await request("POST", `${base}/leave`);
                setModal(null);
                setDetail(undefined);
                lastId.current = null;
                await loadList();
              }}
            />
          )
        );
      case "server-delete":
        return (
          shown && (
            <DeleteDialog
              title="Excluir servidor"
              name={shown.name}
              consequence="Todas as categorias e canais de voz serão removidos e quem estiver neles será desconectado."
              submit={async () => {
                await request("DELETE", base);
                setModal(null);
                setDetail(undefined);
                await loadList();
              }}
            />
          )
        );
      case "category-new":
        return (
          <NameDialog
            title="Criar categoria"
            description="Categorias agrupam os canais de voz do servidor."
            label="Nome da categoria"
            action="Criar categoria"
            submit={(name) => change("POST", `${base}/categories`, { name })}
          />
        );
      case "category-edit":
        return (
          <NameDialog
            title="Editar categoria"
            label="Nome da categoria"
            initial={m.category.name}
            action="Salvar"
            submit={(name) =>
              change("PATCH", `${base}/categories/${m.category.id}`, { name })
            }
          />
        );
      case "category-delete":
        return (
          <DeleteDialog
            title="Excluir categoria"
            name={m.category.name}
            consequence="Os canais desta categoria continuam no servidor, sem categoria."
            submit={() =>
              change("DELETE", `${base}/categories/${m.category.id}`)
            }
          />
        );
      case "channel-new":
        return (
          <NameDialog
            title="Criar canal"
            label="Nome do canal"
            action="Criar canal"
            kindChoice
            categories={shown?.categories}
            category={m.category}
            submit={(name, categoryId, _public, kind) =>
              change("POST", `${base}/channels`, { name, categoryId, kind })
            }
          />
        );
      case "channel-edit":
        return (
          <NameDialog
            title={
              m.channel.kind === "text"
                ? "Editar canal de texto"
                : "Editar canal de voz"
            }
            label="Nome do canal"
            initial={m.channel.name}
            action="Salvar"
            categories={shown?.categories}
            category={m.channel.categoryId}
            submit={(name, categoryId) =>
              change("PATCH", `${base}/channels/${m.channel.id}`, {
                name,
                categoryId,
              })
            }
          />
        );
      case "channel-delete":
        return (
          <DeleteDialog
            title="Excluir canal de voz"
            name={m.channel.name}
            consequence="Quem estiver no canal será desconectado."
            submit={() => change("DELETE", `${base}/channels/${m.channel.id}`)}
          />
        );
    }
  }

  return (
    <Slots.Provider value={{ people: peopleSlot, call: callSlot }}>
      <div className="flex min-h-0 w-full flex-1 gap-3 p-3 sm:p-4">
        {/* Servidores, canais e conta formam um só bloco, divididos por bordas. */}
        <div className="flex w-80 shrink-0 flex-col overflow-hidden rounded-xl border border-sidebar-border bg-sidebar text-sidebar-foreground">
          <div className="flex min-h-0 flex-1">
            <nav
              aria-label="Servidores"
              className="flex w-16 shrink-0 flex-col items-center gap-2 overflow-y-auto border-r border-sidebar-border bg-black/15 py-3"
            >
              {servers === undefined ? (
                <LoaderCircle
                  aria-label="Carregando servidores"
                  className="size-4 animate-spin text-muted-foreground"
                />
              ) : (
                servers.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    title={s.name}
                    aria-label={s.name}
                    aria-current={s.slug === selected ? "page" : undefined}
                    onClick={() => onSelect(s.slug)}
                    className={cn(
                      "grid size-11 shrink-0 place-items-center rounded-2xl text-sm font-semibold outline-none transition-[border-radius,background-color,color] focus-visible:ring-3 focus-visible:ring-ring/50",
                      s.slug === selected
                        ? "rounded-xl bg-primary text-primary-foreground"
                        : "bg-muted text-foreground hover:rounded-xl hover:bg-primary/20",
                    )}
                  >
                    {initials(s.name) || <ServerIcon className="size-4" />}
                  </button>
                ))
              )}
              <Action
                label="Criar servidor"
                side="right"
                variant="outline"
                className="size-11 rounded-2xl border-dashed text-success"
                onClick={() => setModal({ kind: "server-new" })}
              >
                <Plus aria-hidden="true" />
              </Action>
              <Action
                label="Explorar servidores"
                side="right"
                variant="outline"
                className="size-11 rounded-2xl border-dashed text-primary"
                onClick={() => setModal({ kind: "explore" })}
              >
                <Compass aria-hidden="true" />
              </Action>
            </nav>

            <aside
              aria-label={shown ? `Canais de ${shown.name}` : "Canais"}
              className="flex min-w-0 flex-1 flex-col overflow-hidden"
            >
              {shown ? (
                <>
                  <header className="flex shrink-0 items-center gap-1 border-b border-sidebar-border py-2 pr-1.5 pl-3">
                    <h1
                      className="min-w-0 flex-1 truncate text-sm font-semibold"
                      title={shown.name}
                    >
                      {shown.name}
                    </h1>
                    {shown.public && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span
                            tabIndex={0}
                            className="grid size-7 place-items-center rounded-md text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                            aria-label="Servidor público"
                          >
                            <Globe aria-hidden="true" className="size-3.5" />
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="bottom" sideOffset={6}>
                          Servidor público
                        </TooltipContent>
                      </Tooltip>
                    )}
                    {invite && (
                      <Action
                        label="Convidar amigos"
                        onClick={() => setModal({ kind: "invite" })}
                      >
                        <UserPlus aria-hidden="true" />
                      </Action>
                    )}
                    {admin && (
                      <>
                        <Action
                          label="Criar canal"
                          onClick={() =>
                            setModal({ kind: "channel-new", category: null })
                          }
                        >
                          <Plus aria-hidden="true" />
                        </Action>
                        <Action
                          label="Editar servidor"
                          onClick={() => setModal({ kind: "server-edit" })}
                        >
                          <Settings aria-hidden="true" />
                        </Action>
                        <Action
                          label="Excluir servidor"
                          onClick={() => setModal({ kind: "server-delete" })}
                          className="hover:text-destructive"
                        >
                          <Trash2 aria-hidden="true" />
                        </Action>
                      </>
                    )}
                    {!admin && (
                      <Action
                        label="Sair do servidor"
                        onClick={() => setModal({ kind: "server-leave" })}
                        className="hover:text-destructive"
                      >
                        <LogOut aria-hidden="true" />
                      </Action>
                    )}
                  </header>
                  <ScrollArea className="min-h-0 flex-1">
                    <div className="space-y-3 p-2">
                      {shown.channels.length === 0 &&
                        shown.categories.length === 0 && (
                          <p className="px-2 py-4 text-center text-xs leading-5 text-muted-foreground">
                            {admin
                              ? "Crie categorias e canais de voz para começar."
                              : "Este servidor ainda não tem canais de voz."}
                          </p>
                        )}
                      {groups.map(({ category, channels }) =>
                        !category && channels.length === 0 ? null : (
                          <section
                            key={category?.id ?? "none"}
                            className="space-y-0.5"
                          >
                            {category && (
                              <div className="group/category flex h-7 items-center gap-1 pl-2">
                                <h2
                                  className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase"
                                  title={category.name}
                                >
                                  {category.name}
                                </h2>
                                {admin && (
                                  <span className="flex items-center opacity-0 transition-opacity group-hover/category:opacity-100 group-focus-within/category:opacity-100">
                                    <Action
                                      label="Criar canal nesta categoria"
                                      onClick={() =>
                                        setModal({
                                          kind: "channel-new",
                                          category: category.id,
                                        })
                                      }
                                    >
                                      <Plus aria-hidden="true" />
                                    </Action>
                                    <Action
                                      label="Editar categoria"
                                      onClick={() =>
                                        setModal({
                                          kind: "category-edit",
                                          category,
                                        })
                                      }
                                    >
                                      <Pencil aria-hidden="true" />
                                    </Action>
                                    <Action
                                      label="Excluir categoria"
                                      onClick={() =>
                                        setModal({
                                          kind: "category-delete",
                                          category,
                                        })
                                      }
                                      className="hover:text-destructive"
                                    >
                                      <Trash2 aria-hidden="true" />
                                    </Action>
                                  </span>
                                )}
                              </div>
                            )}
                            <ul className="space-y-0.5">
                              {channels.map(channelRow)}
                              {category && channels.length === 0 && (
                                <li className="px-2 py-1 text-xs text-muted-foreground">
                                  Nenhum canal.
                                </li>
                              )}
                            </ul>
                          </section>
                        ),
                      )}
                      {admin && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="w-full justify-start text-muted-foreground"
                          onClick={() => setModal({ kind: "category-new" })}
                        >
                          <FolderPlus aria-hidden="true" />
                          Criar categoria
                        </Button>
                      )}
                    </div>
                  </ScrollArea>
                </>
              ) : servers?.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
                  <ServerIcon
                    aria-hidden="true"
                    className="size-5 text-primary"
                  />
                  <p className="text-xs leading-5 text-muted-foreground">
                    Crie um servidor ou entre em um servidor público para
                    começar.
                  </p>
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => setModal({ kind: "server-new" })}
                    >
                      <Plus aria-hidden="true" />
                      Criar servidor
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => setModal({ kind: "explore" })}
                    >
                      <Compass aria-hidden="true" />
                      Explorar
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="grid flex-1 place-items-center">
                  <LoaderCircle
                    aria-label="Carregando servidor"
                    className="size-4 animate-spin text-muted-foreground"
                  />
                </div>
              )}
            </aside>
          </div>
          <Dock slot={callSlot} setSlot={setCallSlot}>
            {account}
          </Dock>
        </div>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          {error && (
            <div
              role="alert"
              className="flex shrink-0 items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
            >
              <TriangleAlert
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0"
              />
              <span className="min-w-0 flex-1 break-words">{error}</span>
              <button
                type="button"
                aria-label="Fechar aviso"
                onClick={() => setError("")}
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </div>
          )}
          {openText &&
            shown &&
            renderText({
              server: { id: shown.id, name: shown.name },
              channel: { id: openText.id, name: openText.name },
            })}
          {/* A chamada continua montada, só escondida, com um canal de texto aberto. */}
          <div className={openText ? "hidden" : "contents"}>{children}</div>
        </div>

        <Dialog
          open={modal !== null}
          onOpenChange={(open) => !open && setModal(null)}
        >
          <DialogContent>{modal && modalContent(modal)}</DialogContent>
        </Dialog>
      </div>
    </Slots.Provider>
  );
}
