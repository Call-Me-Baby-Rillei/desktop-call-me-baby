import { FormEvent, ReactNode, useCallback, useEffect, useState } from "react";
import {
  Check,
  ChevronDown,
  FolderPlus,
  LoaderCircle,
  Pencil,
  Phone,
  Plus,
  Server as ServerIcon,
  Shield,
  Trash2,
  TriangleAlert,
  Volume2,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";

// Compartilhado entre o app web e o desktop: cada um fornece o próprio request.
export type Request = <T>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: object,
) => Promise<T>;

export type ServerSummary = { id: number; name: string; admin: boolean };
export type Category = { id: number; name: string };
export type VoiceChannel = {
  id: number;
  serverId: number;
  categoryId: number | null;
  name: string;
};
export type ServerDetail = ServerSummary & {
  categories: Category[];
  channels: VoiceChannel[];
};
export type JoinTarget = { id: number; name: string; server: string };

const message = (e: unknown) =>
  e instanceof Error ? e.message : String(e);
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]?.toUpperCase())
    .join("");

function NameForm({
  label,
  initial = "",
  submit,
  cancel,
  children,
}: {
  label: string;
  initial?: string;
  submit: (name: string, data: FormData) => Promise<void>;
  cancel: () => void;
  children?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      await submit(String(data.get("name") ?? ""), data);
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }
  return (
    <form onSubmit={save} className="space-y-2" aria-label={label}>
      <div className="flex items-center gap-1.5">
        <Input
          name="name"
          defaultValue={initial}
          aria-label={label}
          placeholder={label}
          maxLength={64}
          required
          autoFocus
          className="h-8"
          onKeyDown={(e) => e.key === "Escape" && cancel()}
        />
        <Button
          type="submit"
          size="icon-sm"
          aria-label="Salvar"
          disabled={busy}
        >
          {busy ? (
            <LoaderCircle aria-hidden="true" className="animate-spin" />
          ) : (
            <Check aria-hidden="true" />
          )}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Cancelar"
          onClick={cancel}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {children}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

function Confirm({
  label,
  run,
}: {
  label: string;
  run: () => Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!asking)
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={label}
        title={label}
        onClick={() => setAsking(true)}
      >
        <Trash2 aria-hidden="true" />
      </Button>
    );
  return (
    <span className="inline-flex items-center gap-1">
      <Button
        type="button"
        variant="destructive"
        size="xs"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await run();
          } finally {
            setBusy(false);
            setAsking(false);
          }
        }}
      >
        {busy && <LoaderCircle aria-hidden="true" className="animate-spin" />}
        Excluir
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Cancelar exclusão"
        onClick={() => setAsking(false)}
      >
        <X aria-hidden="true" />
      </Button>
    </span>
  );
}

type Editing =
  | { kind: "server-new" }
  | { kind: "server" }
  | { kind: "category-new" }
  | { kind: "category"; id: number }
  | { kind: "channel-new"; category: number | null }
  | { kind: "channel"; id: number }
  | null;

export function ServerBrowser({
  request,
  onJoin,
  joining,
  footer,
}: {
  request: Request;
  onJoin: (target: JoinTarget) => void;
  /** Canal em conexão, para desabilitar outras entradas. */
  joining?: number | null;
  footer?: ReactNode;
}) {
  const [servers, setServers] = useState<ServerSummary[]>();
  const [selected, setSelected] = useState<number | null>(null);
  const [detail, setDetail] = useState<ServerDetail>();
  const [editing, setEditing] = useState<Editing>(null);
  const [error, setError] = useState("");

  const loadList = useCallback(async () => {
    try {
      const list = await request<ServerSummary[]>("GET", "/servers");
      setServers(list);
      setSelected((current) =>
        current !== null && list.some((s) => s.id === current)
          ? current
          : (list[0]?.id ?? null),
      );
    } catch (e) {
      setError(message(e));
      setServers((old) => old ?? []);
    }
  }, [request]);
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
    void loadList();
  }, [loadList]);
  useEffect(() => {
    setEditing(null);
    if (selected === null) setDetail(undefined);
    else void loadDetail(selected);
  }, [selected, loadDetail]);

  // Executa uma alteração e recarrega o servidor; o erro volta ao formulário.
  async function change(
    method: "POST" | "PATCH" | "DELETE",
    path: string,
    body?: object,
  ) {
    setError("");
    await request(method, path, body);
    setEditing(null);
    if (selected !== null) await loadDetail(selected);
  }
  async function remove(path: string) {
    try {
      await change("DELETE", path);
    } catch (e) {
      setError(message(e));
    }
  }

  const base = detail ? `/servers/${detail.id}` : "";
  const admin = Boolean(detail?.admin);
  const groups: { category: Category | null; channels: VoiceChannel[] }[] =
    detail
      ? [
          {
            category: null,
            channels: detail.channels.filter((c) => c.categoryId === null),
          },
          ...detail.categories.map((category) => ({
            category,
            channels: detail.channels.filter(
              (c) => c.categoryId === category.id,
            ),
          })),
        ]
      : [];

  function channelForm(channel?: VoiceChannel, category: number | null = null) {
    const current = channel ? channel.categoryId : category;
    return (
      <NameForm
        label={channel ? "Nome do canal" : "Nome do novo canal"}
        initial={channel?.name}
        cancel={() => setEditing(null)}
        submit={async (name, data) => {
          const raw = String(data.get("category") ?? "");
          const body = { name, categoryId: raw ? Number(raw) : null };
          if (channel) await change("PATCH", `${base}/channels/${channel.id}`, body);
          else await change("POST", `${base}/channels`, body);
        }}
      >
        {detail && detail.categories.length > 0 && (
          <NativeSelect
            name="category"
            aria-label="Categoria do canal"
            defaultValue={current === null ? "" : String(current)}
            className="w-full"
          >
            <NativeSelectOption value="">Sem categoria</NativeSelectOption>
            {detail.categories.map((c) => (
              <NativeSelectOption key={c.id} value={String(c.id)}>
                {c.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </NameForm>
    );
  }

  return (
    <div className="flex min-h-0 w-full flex-1 gap-3 p-3 sm:p-4">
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
              aria-current={s.id === selected ? "page" : undefined}
              onClick={() => setSelected(s.id)}
              className={cn(
                "grid size-11 shrink-0 place-items-center rounded-2xl text-sm font-semibold outline-none transition-[border-radius,background-color,color] focus-visible:ring-3 focus-visible:ring-ring/50",
                s.id === selected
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
          onClick={() => setEditing({ kind: "server-new" })}
        >
          <Plus aria-hidden="true" />
        </Button>
      </nav>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto">
        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
          >
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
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

        {editing?.kind === "server-new" && (
          <div className="rounded-xl border border-border bg-card/80 p-4">
            <h2 className="mb-1 text-sm font-semibold">Novo servidor</h2>
            <p className="mb-3 text-xs text-muted-foreground">
              Você será o administrador e o único que pode alterá-lo.
            </p>
            <NameForm
              label="Nome do servidor"
              cancel={() => setEditing(null)}
              submit={async (name) => {
                const created = await request<ServerSummary>("POST", "/servers", {
                  name,
                });
                setEditing(null);
                await loadList();
                setSelected(created.id);
              }}
            />
          </div>
        )}

        {servers?.length === 0 && editing?.kind !== "server-new" && (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border/80 bg-muted/15 p-8 text-center">
            <ServerIcon aria-hidden="true" className="size-6 text-primary" />
            <h2 className="text-base font-semibold">Nenhum servidor ainda</h2>
            <p className="max-w-xs text-sm text-muted-foreground">
              Crie um servidor para organizar os canais de voz em categorias.
            </p>
            <Button type="button" onClick={() => setEditing({ kind: "server-new" })}>
              <Plus aria-hidden="true" />
              Criar servidor
            </Button>
          </div>
        )}

        {detail && (
          <div className="flex min-h-0 flex-col rounded-xl border border-border bg-card/70 shadow-sm">
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
              {editing?.kind === "server" ? (
                <div className="w-full">
                  <NameForm
                    label="Nome do servidor"
                    initial={detail.name}
                    cancel={() => setEditing(null)}
                    submit={async (name) => {
                      await change("PATCH", base, { name });
                      await loadList();
                    }}
                  />
                </div>
              ) : (
                <>
                  <div className="flex min-w-0 items-center gap-2">
                    <h1 className="truncate text-lg font-semibold tracking-tight">
                      {detail.name}
                    </h1>
                    {admin && (
                      <Badge variant="secondary" className="gap-1">
                        <Shield aria-hidden="true" className="size-3" />
                        Admin
                      </Badge>
                    )}
                  </div>
                  {admin && (
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setEditing({ kind: "category-new" })}
                      >
                        <FolderPlus aria-hidden="true" />
                        Categoria
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setEditing({ kind: "channel-new", category: null })
                        }
                      >
                        <Plus aria-hidden="true" />
                        Canal
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label="Renomear servidor"
                        title="Renomear servidor"
                        onClick={() => setEditing({ kind: "server" })}
                      >
                        <Pencil aria-hidden="true" />
                      </Button>
                      <Confirm
                        label="Excluir servidor"
                        run={async () => {
                          try {
                            await request("DELETE", base);
                            setDetail(undefined);
                            setSelected(null);
                            await loadList();
                          } catch (e) {
                            setError(message(e));
                          }
                        }}
                      />
                    </div>
                  )}
                </>
              )}
            </header>

            <div className="space-y-4 p-3">
              {editing?.kind === "category-new" && (
                <NameForm
                  label="Nome da nova categoria"
                  cancel={() => setEditing(null)}
                  submit={(name) => change("POST", `${base}/categories`, { name })}
                />
              )}
              {editing?.kind === "channel-new" && editing.category === null &&
                channelForm(undefined, null)}

              {detail.channels.length === 0 && detail.categories.length === 0 && (
                <p className="px-2 py-6 text-center text-sm text-muted-foreground">
                  {admin
                    ? "Crie categorias e canais de voz para começar."
                    : "Este servidor ainda não tem canais de voz."}
                </p>
              )}

              {groups.map(({ category, channels }) =>
                !category && channels.length === 0 ? null : (
                  <div key={category?.id ?? "none"} className="space-y-1">
                    {category && (
                      <div className="group/category flex items-center justify-between gap-2 px-1">
                        {editing?.kind === "category" && editing.id === category.id ? (
                          <div className="w-full">
                            <NameForm
                              label="Nome da categoria"
                              initial={category.name}
                              cancel={() => setEditing(null)}
                              submit={(name) =>
                                change("PATCH", `${base}/categories/${category.id}`, {
                                  name,
                                })
                              }
                            />
                          </div>
                        ) : (
                          <>
                            <h2 className="flex min-w-0 items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                              <ChevronDown aria-hidden="true" className="size-3" />
                              <span className="truncate">{category.name}</span>
                            </h2>
                            {admin && (
                              <div className="flex items-center gap-0.5">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label={`Criar canal em ${category.name}`}
                                  title="Criar canal"
                                  onClick={() =>
                                    setEditing({
                                      kind: "channel-new",
                                      category: category.id,
                                    })
                                  }
                                >
                                  <Plus aria-hidden="true" />
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label={`Renomear categoria ${category.name}`}
                                  title="Renomear categoria"
                                  onClick={() =>
                                    setEditing({ kind: "category", id: category.id })
                                  }
                                >
                                  <Pencil aria-hidden="true" />
                                </Button>
                                <Confirm
                                  label={`Excluir categoria ${category.name} (os canais ficam sem categoria)`}
                                  run={() =>
                                    remove(`${base}/categories/${category.id}`)
                                  }
                                />
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    )}
                    {category &&
                      editing?.kind === "channel-new" &&
                      editing.category === category.id &&
                      channelForm(undefined, category.id)}
                    <ul className="space-y-0.5">
                      {channels.map((ch) => (
                        <li key={ch.id}>
                          {editing?.kind === "channel" && editing.id === ch.id ? (
                            <div className="rounded-lg bg-muted/30 p-2">
                              {channelForm(ch)}
                            </div>
                          ) : (
                            <div className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/40">
                              <Volume2
                                aria-hidden="true"
                                className="size-4 shrink-0 text-muted-foreground"
                              />
                              <span className="min-w-0 flex-1 truncate text-sm">
                                {ch.name}
                              </span>
                              {admin && (
                                <>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={`Editar canal ${ch.name}`}
                                    title="Editar canal"
                                    onClick={() =>
                                      setEditing({ kind: "channel", id: ch.id })
                                    }
                                  >
                                    <Pencil aria-hidden="true" />
                                  </Button>
                                  <Confirm
                                    label={`Excluir canal ${ch.name}`}
                                    run={() => remove(`${base}/channels/${ch.id}`)}
                                  />
                                </>
                              )}
                              <Button
                                type="button"
                                size="xs"
                                variant="secondary"
                                aria-label={`Entrar em ${ch.name}`}
                                disabled={joining != null}
                                onClick={() =>
                                  onJoin({ id: ch.id, name: ch.name, server: detail.name })
                                }
                              >
                                {joining === ch.id ? (
                                  <LoaderCircle
                                    aria-hidden="true"
                                    className="animate-spin"
                                  />
                                ) : (
                                  <Phone aria-hidden="true" />
                                )}
                                Entrar
                              </Button>
                            </div>
                          )}
                        </li>
                      ))}
                      {category && channels.length === 0 && (
                        <li className="px-2 py-1 text-xs text-muted-foreground">
                          Nenhum canal nesta categoria.
                        </li>
                      )}
                    </ul>
                  </div>
                ),
              )}
            </div>
          </div>
        )}
        {footer}
      </section>
    </div>
  );
}
