import { createRequire } from "node:module";
const { chromium } = createRequire(
  new URL("../../frontend/package.json", import.meta.url),
)("playwright");
import assert from "node:assert/strict";
const password = process.env.TEST_PASSWORD;
assert.ok(password, "Defina TEST_PASSWORD para as contas de teste");
const browser = await chromium.launch({
  channel: "chrome",
  args: [
    "--host-resolver-rules=MAP *.cmb.test 127.0.0.1:14443, MAP cmb.test 127.0.0.1:14443",
    "--no-proxy-server",
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
  ],
});

const click = (p, name) =>
  p.getByRole("button", { name, exact: true }).click({ timeout: 8000 });
async function join(name) {
  const p = await browser.newPage({ ignoreHTTPSErrors: true });
  p.on("pageerror", (e) => console.error(name, e.message));

  await p.addInitScript(() => {
    window.pcs = [];
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(...args) {
        super(...args);
        window.pcs.push(this);
      }
    };
    // O microfone simulado do Chrome pode travar conforme o áudio do sistema.
    navigator.mediaDevices.getUserMedia = async () => {
      const ac = new AudioContext();
      const dest = ac.createMediaStreamDestination();
      const osc = ac.createOscillator();
      osc.connect(dest);
      osc.start();
      return dest.stream;
    };
    navigator.mediaDevices.getDisplayMedia = async ({ audio }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1280;
      canvas.height = 720;
      const ctx = canvas.getContext("2d");
      setInterval(() => {
        ctx.fillStyle = "hsl(" + ((Date.now() / 10) % 360) + ",70%,50%)";
        ctx.fillRect(0, 0, 1280, 720);
      }, 33);
      const stream = canvas.captureStream(30);
      if (audio) {
        const ac = new AudioContext();
        const dest = ac.createMediaStreamDestination();
        const osc = ac.createOscillator();
        osc.connect(dest);
        osc.start();
        stream.addTrack(dest.stream.getAudioTracks()[0]);
      }
      window.source = stream.getVideoTracks()[0];
      return stream;
    };
  });
  await p.goto("https://cmb.test");
  await p.locator("#login").fill(name);
  await p.locator("#password").fill(password);
  await click(p, "Entrar");
  // Canal de voz criado por setup.cjs.
  await click(p, "Entrar em Sala");
  await p
    .getByRole("button", { name: "Silenciar microfone" })
    .waitFor({ timeout: 12000 })
    .catch(async (e) => {
      console.log(await p.locator("body").innerText());
      throw e;
    });
  return p;
}
try {
  const p = await join("Browser");
  p.on("console", (msg) => {
    if (["error", "warning"].includes(msg.type()))
      console.log(
        msg
          .text()
          .replace(/access_token=[^ ]+/g, "REDACTED")
          .slice(0, 90),
      );
  });
  await click(p, "Compartilhar tela");
  await click(p, "Iniciar compartilhamento");
  await p
    .locator("article")
    .filter({ hasText: "Browser" })
    .getByText("Aguardando público")
    .waitFor();
  (await import("node:fs")).writeFileSync(process.env.TLS_DIR + "/ready", "ok");
  console.log("Browser ready");
  await p.getByText("Native assistindo").waitFor({ timeout: 35000 });
  await p.waitForFunction(
    async () => {
      for (const pc of window.pcs)
        for (const s of (await pc.getStats()).values())
          if (
            s.type === "inbound-rtp" &&
            s.kind === "audio" &&
            s.totalAudioEnergy > 0
          )
            return true;
      return false;
    },
    null,
    { timeout: 5000 },
  );
  console.log("Áudio Rust recebido no navegador");
  await p
    .locator("article")
    .filter({ hasText: "Browser" })
    .getByText("Aguardando público")
    .waitFor();
  console.log("Sem público");
  await click(p, "Encerrar compartilhamento");
  await click(p, "Assistir");
  await p.waitForFunction(
    () => document.querySelector("video")?.videoWidth > 0,
    null,
    { timeout: 10000 },
  );
  console.log(
    "Vídeo Rust decodificado no Chrome:",
    await p.evaluate(() => {
      const v = document.querySelector("video");
      return v.videoWidth + "x" + v.videoHeight;
    }),
  );
  await p.getByText("Browser assistindo").waitFor();
  const frames = () =>
    p.evaluate(
      () => document.querySelector("video")?.getVideoPlaybackQuality().totalVideoFrames ?? 0,
    );
  if (process.env.TEST_ENCODED_FAIL) {
    const track = () =>
      document.querySelector("video")?.srcObject?.getVideoTracks()[0]?.id;
    const first = await p.evaluate(track);
    await p.waitForFunction(
      (old) => {
        const v = document.querySelector("video");
        const id = v?.srcObject?.getVideoTracks()[0]?.id;
        return id && id !== old && v.videoWidth > 0;
      },
      first,
      { timeout: 15000 },
    );
    console.log("Chrome passou para a faixa nova sem clicar de novo");
  }
  const before = await frames();
  await p.waitForTimeout(3000);
  const shown = (await frames()) - before;
  console.log("Quadros exibidos em 3 s:", shown);
  assert.ok(shown > 45, "Vídeo travado");
  await click(p, "Parar de assistir");
  await p.locator("video").waitFor({ state: "detached" });
} finally {
  await browser.close();
}
