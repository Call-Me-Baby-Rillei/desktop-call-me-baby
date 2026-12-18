import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  AudioLines,
  Mic,
  MicOff,
  Headphones,
  HeadphoneOff,
  ScreenShare,
  Monitor,
  Phone,
  PhoneOff,
  LogOut,
  Download,
  Gauge,
  Play,
  Volume2,
  VolumeX,
  Square,
  ChevronRight,
  Radio,
} from "lucide-react";
import "./style.css";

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
function App() {
  const [user, setUser] = useState<Account | null>();
  const [channel, setChannel] = useState<Channel>();
  const [metrics, setMetrics] = useState<Metrics>();
  const [joining, setJoining] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sources, setSources] = useState<Source[]>();
  const [chosen, setChosen] = useState("");
  const [update, setUpdate] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [quality, setQuality] = useState("720p");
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
  async function join() {
    setJoining(true);
    setError("");
    try {
      await invoke("join");
    } catch (e) {
      setError(String(e));
    } finally {
      setChannel(undefined);
      setMetrics(undefined);
      setJoining(false);
      setSources(undefined);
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
  const me = channel?.members.find((p) => p.id === channel.id);
  const screens = channel?.members.filter((p) => p.stream) ?? [];
  return (
    <main>
      <header>
        <div className="brand">
          <AudioLines /> Call Me Baby
        </div>
        {user && (
          <div className="profile">
            {user.username}
            {!joining && (
              <button
                onClick={async () => {
                  setError("");
                  try {
                    await invoke("logout");
                  } catch (e) {
                    setError(String(e));
                  } finally {
                    setUser(null);
                  }
                }}
              >
                <LogOut />
                Sair da conta
              </button>
            )}
          </div>
        )}
      </header>
      {update && !joining && (
        <div className="update" role="status">
          <span>
            {updating
              ? `Baixando a versão ${update}. O aplicativo vai reabrir sozinho.`
              : `Versão ${update} disponível.`}
          </span>
          <button className="primary" disabled={updating} onClick={install}>
            <Download />
            {updating ? "Atualizando…" : "Atualizar"}
          </button>
        </div>
      )}
      {(error || channel?.notice) && (
        <p role="alert">{error || channel?.notice}</p>
      )}
      {user === undefined ? (
        <p>Verificando sessão…</p>
      ) : !user ? (
        <form onSubmit={login}>
          <h1>Entrar</h1>
          <p>Use sua conta do Call Me Baby.</p>
          <label>
            E-mail ou nome de usuário
            <input name="login" autoComplete="username" required />
          </label>
          <label>
            Senha
            <input
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          </label>
          <label className="check">
            <input name="remember" type="checkbox" />
            Manter sessão neste computador
          </label>
          <button className="primary" disabled={busy}>
            Entrar <ChevronRight />
          </button>
        </form>
      ) : !channel || !me ? (
        <section className="lobby">
          <div className="wave">
            {[14, 26, 44, 32, 74, 48, 20, 36, 56, 27, 16].map((n, i) => (
              <i key={i} style={{ height: n }} />
            ))}
          </div>
          <h1>Sala Geral</h1>
          <p>
            {joining
              ? "Conectando ao canal de voz…"
              : "Ao entrar, você ativa o microfone padrão do computador."}
          </p>
          {joining ? (
            <button onClick={() => invoke("leave")}>Cancelar</button>
          ) : (
            <button
              className="primary"
              disabled={updating}
              onClick={join}
            >
              <Phone />
              Entrar na sala
            </button>
          )}
        </section>
      ) : (
        <>
          <div className="heading">
            <h1>Sala Geral</h1>
            <span className="connected">
              <Radio /> Voz conectada
            </span>
          </div>
          <div className="grid">
            <aside>
              <h2>Pessoas · {channel.members.length}</h2>
              {channel.members.map((p) => (
                <div className="person" key={p.id}>
                  <b
                    className={
                      channel.speaking.includes(p.id) ? "speaking" : ""
                    }
                  >
                    {Array.from(p.name)[0].toUpperCase()}
                  </b>
                  <span>
                    {p.name}
                    {p.id === me.id ? " (você)" : ""}
                  </span>
                  {p.stream && <Monitor />}
                  {channel.speaking.includes(p.id) && <AudioLines />}
                </div>
              ))}
            </aside>
            <section>
              <div className="heading">
                <h2>Transmissões</h2>
                {channel.source ? (
                  <button onClick={() => action("end")}>
                    <Square />
                    Encerrar
                  </button>
                ) : (
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={selectWindow}
                  >
                    <ScreenShare />
                    Compartilhar janela
                  </button>
                )}
              </div>
              {sources ? (
                <div className="picker">
                  <label>
                    Janela para compartilhar
                    <select
                      value={chosen}
                      onChange={(e) => setChosen(e.target.value)}
                    >
                      <option value="">Selecione uma janela</option>
                      {sources.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Qualidade
                    <select
                      value={quality}
                      onChange={(e) => setQuality(e.target.value)}
                    >
                      <option value="720p">720p, 30 fps</option>
                      <option value="1080p">1080p, 30 fps</option>
                    </select>
                  </label>
                  <p>
                    {sources.length
                      ? "O primeiro espectador inicia a captura, sem áudio do jogo. 1080p usa mais CPU e internet."
                      : "Nenhuma janela visível. Verifique a permissão de gravação de tela."}
                  </p>
                  <div className="buttons">
                    <button onClick={() => setSources(undefined)}>
                      Cancelar
                    </button>
                    <button
                      className="primary"
                      disabled={!chosen}
                      onClick={() => {
                        action("share", {
                          source: sources.find((w) => w.id === chosen),
                          quality,
                        });
                        setSources(undefined);
                      }}
                    >
                      Anunciar
                    </button>
                  </div>
                </div>
              ) : null}
              {!screens.length && !sources && (
                <div className="empty">
                  <Monitor />
                  <h3>Ninguém está transmitindo</h3>
                  <p>
                    Quando uma janela estiver disponível, escolha qual assistir.
                  </p>
                </div>
              )}
              {screens.map((p) => {
                const viewers = channel.members.filter(
                  (m) => m.watching === p.stream,
                );
                const mine = p.id === me.id,
                  selected = me.watching === p.stream;
                return (
                  <article key={p.stream}>
                    <div>
                      <strong>{mine ? channel.source?.title : p.name}</strong>
                      <p>
                        {mine && channel.publishing
                          ? `Ao vivo em até ${channel.quality} · `
                          : ""}
                        {viewers.length
                          ? viewers
                              .map(
                                (v) =>
                                  v.name +
                                  (v.playing ? " assistindo" : " conectando"),
                              )
                              .join(", ")
                          : "Aguardando espectadores"}
                      </p>
                    </div>
                    {!mine && (
                      <button
                        onClick={() =>
                          action("watch", { stream: selected ? "" : p.stream })
                        }
                      >
                        {selected ? <Square /> : <Play />}
                        {selected ? "Parar" : "Assistir"}
                      </button>
                    )}
                  </article>
                );
              })}
              {me.watching && (
                <button onClick={() => action("game")}>
                  {channel.game ? <Volume2 /> : <VolumeX />}Som da transmissão{" "}
                  {channel.game ? "ativo" : "desativado"}
                </button>
              )}
            </section>
          </div>
          <div className="metrics">
            <span>
              {metrics
                ? [
                    `App: ${show(metrics.cpu, 1)}% de CPU, ${show(metrics.ramMb)} MB`,
                    describe("Envio", metrics.upload),
                    describe("Recepção", metrics.player),
                    !metrics.saving && "Não foi possível salvar as métricas",
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : "Medindo desempenho…"}
            </span>
            <button
              onClick={() =>
                invoke("open_metrics").catch((e) => setError(String(e)))
              }
            >
              <Gauge />
              Abrir métricas
            </button>
          </div>
          <footer>
            <button
              className={channel.muted ? "off" : ""}
              onClick={() => action("mute")}
            >
              {channel.muted ? <MicOff /> : <Mic />}
              {channel.muted ? "Ativar microfone" : "Silenciar"}
            </button>
            <button
              className={channel.deaf ? "off" : ""}
              onClick={() => action("deafen")}
            >
              {channel.deaf ? <HeadphoneOff /> : <Headphones />}
              {channel.deaf ? "Voltar a ouvir" : "Ensurdecer"}
            </button>
            <button className="exit" onClick={() => invoke("leave")}>
              <PhoneOff />
              Sair da sala
            </button>
          </footer>
        </>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
