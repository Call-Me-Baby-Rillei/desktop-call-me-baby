import { useEffect, useRef } from "react";

// Compartilhado entre o app web e o desktop. Os arquivos ficam em public/sounds.

type Cue = "join" | "leave" | "self-join" | "self-leave";

const files = { join: "/sounds/join.mp3", leave: "/sounds/leave.mp3" };
// Os sons das outras pessoas tocam um pouco mais baixo que os seus.
const volume: Record<Cue, number> = {
  "self-join": 0.7,
  "self-leave": 0.7,
  join: 0.5,
  leave: 0.5,
};

let context: AudioContext | undefined;
const buffers = new Map<string, Promise<AudioBuffer | null>>();

function load(ctx: AudioContext, url: string) {
  let buffer = buffers.get(url);
  if (!buffer) {
    buffer = fetch(url)
      .then((res) => res.arrayBuffer())
      .then((data) => ctx.decodeAudioData(data))
      .catch(() => null);
    buffers.set(url, buffer);
  }
  return buffer;
}

/** Cria o áudio durante um clique, antes que o navegador bloqueie o som. */
export function primeSounds() {
  try {
    context ??= new AudioContext();
    void context.resume();
    for (const url of Object.values(files)) void load(context, url);
  } catch {
    // Sem Web Audio a chamada segue sem os avisos sonoros.
  }
}

export function playCue(cue: Cue) {
  primeSounds();
  const ctx = context;
  if (!ctx) return;
  const url = cue.endsWith("join") ? files.join : files.leave;
  void load(ctx, url).then((buffer) => {
    if (!buffer || ctx.state !== "running") return;
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    gain.gain.value = volume[cue];
    source.buffer = buffer;
    source.connect(gain).connect(ctx.destination);
    source.start();
  });
}

/**
 * Toca um som quando você entra ou sai da sala e quando outra pessoa entra ou
 * sai. Sem `self` você não está na sala. Ensurdecido, só os seus sons tocam.
 */
export function usePresenceSounds(
  members: string[] | undefined,
  self: string | undefined,
  deafened = false,
) {
  const previous = useRef<Set<string> | null>(null);
  const key = self && members ? [...members].sort().join("\n") : null;
  useEffect(() => {
    if (key === null) {
      if (previous.current) playCue("self-leave");
      previous.current = null;
      return;
    }
    const next = new Set(key.split("\n"));
    const before = previous.current;
    previous.current = next;
    if (!before) {
      playCue("self-join");
      return;
    }
    if (deafened) return;
    if ([...next].some((id) => !before.has(id))) playCue("join");
    else if ([...before].some((id) => !next.has(id))) playCue("leave");
  }, [key, deafened]);
  // Sair desmontando o componente da chamada também avisa.
  useEffect(
    () => () => {
      if (previous.current) playCue("self-leave");
      previous.current = null;
    },
    [],
  );
}
