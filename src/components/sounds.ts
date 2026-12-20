import { useEffect, useRef } from "react";

// Compartilhado entre o app web e o desktop. Os sons são sintetizados, sem arquivos.

type Cue = "join" | "leave" | "self-join" | "self-leave";

// Frequências em Hz; cada nota começa 90 ms depois da anterior.
const notes: Record<Cue, number[]> = {
  join: [659.25, 880],
  leave: [880, 587.33],
  "self-join": [523.25, 659.25, 880],
  "self-leave": [880, 659.25, 440],
};

let context: AudioContext | undefined;

/** Cria o áudio durante um clique, antes que o navegador bloqueie o som. */
export function primeSounds() {
  try {
    context ??= new AudioContext();
    void context.resume();
  } catch {
    // Sem Web Audio a chamada segue sem os avisos sonoros.
  }
}

export function playCue(cue: Cue) {
  primeSounds();
  const ctx = context;
  if (!ctx || ctx.state !== "running") return;
  const start = ctx.currentTime + 0.01;
  notes[cue].forEach((frequency, i) => {
    const at = start + i * 0.09;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.09, at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.22);
    gain.connect(ctx.destination);
    for (const [type, detune] of [
      ["sine", 0],
      ["triangle", 4],
    ] as const) {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = frequency;
      osc.detune.value = detune;
      osc.connect(gain);
      osc.start(at);
      osc.stop(at + 0.24);
    }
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
