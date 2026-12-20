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
  FolderPlus,
  LoaderCircle,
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
};
export type Category = { id: number; name: string };
export type VoiceChannel = {
  id: number;
  serverId: number;
  categoryId: number | null;
  name: string;
  /** Quem está no canal; vem só no detalhe do servidor. */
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

/** Intervalo da atualização de quem está em cada canal. */
const PRESENCE_MS = 5000;

type Modal =
  | { kind: "server-new" }
  | { kind: "server-edit" }
  | { kind: "server-delete" }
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
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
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
      <TooltipContent side="top" sideOffset={6}>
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
  submit: (name: string, category: number | null) => Promise<void>;
}) {
  const form = useSubmit(async (data) => {
    const raw = String(data.get("category") ?? "");
    await submit(String(data.get("name") ?? ""), raw ? Number(raw) : null);
  });
  return (
    <form onSubmit={form.submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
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
    const active = activeChannel === ch.id;
    return (
      <li key={ch.id}>
        <div className="group/channel relative">
          <button
            type="button"
            aria-label={`Entrar em ${ch.name}`}
            aria-current={active ? "true" : undefined}
            disabled={joining != null || active}
            onClick={() =>
              shown &&
              onJoin({
                id: ch.id,
                name: ch.name,
                server: shown.name,
                slug: shown.slug,
              })
            }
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
            ) : (
              <Volume2
                aria-hidden="true"
                className={cn("size-4 shrink-0", active && "text-success")}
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
        {active ? (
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
            submit={async (name) => {
              const created = await request<ServerSummary>("POST", "/servers", {
                name,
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
              submit={async (name) => {
                await change("PATCH", base, { name });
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
            title="Criar canal de voz"
            label="Nome do canal"
            action="Criar canal"
            categories={shown?.categories}
            category={m.category}
            submit={(name, categoryId) =>
              change("POST", `${base}/channels`, { name, categoryId })
            }
          />
        );
      case "channel-edit":
        return (
          <NameDialog
            title="Editar canal de voz"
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
        <div className="flex w-80 shrink-0 flex-col gap-3">
          <div className="flex min-h-0 flex-1 gap-3">
            <nav
              aria-label="Servidores"
              className="flex w-16 shrink-0 flex-col items-center gap-2 overflow-y-auto rounded-xl border border-sidebar-border bg-sidebar py-3"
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
              <Button
                type="button"
                variant="outline"
                size="icon-lg"
                aria-label="Criar servidor"
                title="Criar servidor"
                className="size-11 rounded-2xl border-dashed text-success"
                onClick={() => setModal({ kind: "server-new" })}
              >
                <Plus aria-hidden="true" />
              </Button>
            </nav>

            <aside
              aria-label={shown ? `Canais de ${shown.name}` : "Canais"}
              className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-sidebar-border bg-sidebar text-sidebar-foreground"
            >
              {shown ? (
                <>
                  <header className="flex shrink-0 items-center gap-1 border-b border-sidebar-border/70 py-2 pr-1.5 pl-3">
                    <h1
                      className="min-w-0 flex-1 truncate text-sm font-semibold"
                      title={shown.name}
                    >
                      {shown.name}
                    </h1>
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
                    Crie um servidor para organizar os canais de voz.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setModal({ kind: "server-new" })}
                  >
                    <Plus aria-hidden="true" />
                    Criar servidor
                  </Button>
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
          <div ref={setCallSlot} className="empty:hidden" />
          {account}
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
          {children}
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
