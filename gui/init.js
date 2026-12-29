// Janela (OpenCode 2.7+): pílula "Gravar" acima do composer.
// Toque 1: abre a gravação no servidor (RPC gravar-voz.start) e começa a
// captura do microfone (48 kHz, PCM16). Toque 2: para a captura, empurra os
// blocos PCM16 (push) e fecha o WAV no disco (stop).
const plugin = require("@opencode/plugin")

const SAMPLE_RATE = 48000
const PUSH_CHUNK = 65536

// Manual (sem btoa/String.fromCharCode): o ambiente Psychoscript pode não
// ter btoa, e os bytes do host podem não ser um Uint8Array clássico.
function bytesToBase64(bytes) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  let out = ""
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]
    const hasB = i + 1 < bytes.length
    const hasC = i + 2 < bytes.length
    const b = hasB ? bytes[i + 1] : 0
    const c = hasC ? bytes[i + 2] : 0
    out += alphabet[a >> 2]
    out += alphabet[((a & 3) << 4) | (b >> 4)]
    out += hasB ? alphabet[((b & 15) << 2) | (c >> 6)] : "="
    out += hasC ? alphabet[c & 63] : "="
  }
  return out
}

module.exports = plugin.defineWindow((ctx) => {
  console.info("[gravar] gui carregada (2.7)")
  const { Audio, Server, Toast, Console } = ctx.services
  let state = "idle" // idle | recording | busy
  let handle = null
  let recordingId = null
  const changed = ctx.CreateSignal()

  async function rpc(method, input) {
    const res = await Server.RpcAsync("gravar-voz", method, input)
    return res?.json?.data ?? res?.json ?? {}
  }

  async function toggle() {
    if (state === "busy") return
    if (state === "recording") {
      state = "busy"
      changed.Fire()
      try {
        const bytes = handle ? await handle.StopAsync() : null
        handle = null
        if (bytes && bytes.length > 0 && recordingId) {
          for (let offset = 0; offset < bytes.length; offset += PUSH_CHUNK) {
            await rpc("push", {
              recordingId,
              audioBase64: bytesToBase64(bytes.subarray(offset, offset + PUSH_CHUNK)),
            })
          }
        }
        const stopped = recordingId ? await rpc("stop", { recordingId }) : {}
        recordingId = null
        if (stopped.path) {
          Toast.Success("Gravação salva", `${stopped.path} (${Number(stopped.durationSeconds || 0).toFixed(1)}s)`)
        }
      } catch (error) {
        Console.Error("falha ao gravar", String(error?.message ?? error))
        Toast.Error("Falha na gravação", String(error?.message ?? error))
        if (recordingId) {
          void rpc("cancel", { recordingId }).catch(() => {})
          recordingId = null
        }
      }
      state = "idle"
      changed.Fire()
      return
    }
    try {
      const started = await rpc("start", { sampleRate: SAMPLE_RATE })
      recordingId = started.recordingId
      handle = await Audio.StartCaptureAsync({
        format: "pcm16",
        sampleRate: SAMPLE_RATE,
        channels: 1,
        maxSeconds: 600,
      })
      if (!handle) {
        if (recordingId) await rpc("cancel", { recordingId }).catch(() => {})
        recordingId = null
        Toast.Error("Microfone indisponível", "Nenhum microfone capturável nesta máquina (confira o mute do Windows).")
        return
      }
      state = "recording"
      changed.Fire()
    } catch (error) {
      Console.Error("falha ao iniciar gravação", String(error?.message ?? error))
      Toast.Error("Falha na gravação", String(error?.message ?? error))
    }
  }

  ctx.AddComposerPill({
    id: "gravar",
    show: () => {
      void changed.Version()
      if (state === "recording") {
        return { label: "● Gravando… (toque p/ salvar)", tone: "danger", title: "Gravação de voz — toque para salvar o WAV" }
      }
      if (state === "busy") {
        return { label: "Salvando…", title: "Salvando a gravação no workspace" }
      }
      return { label: "Gravar", title: "Gravar voz para narração (salva WAV no workspace)" }
    },
    run: () => {
      void toggle()
    },
  })

  Console.Log("gui carregada (2.7)")
})
