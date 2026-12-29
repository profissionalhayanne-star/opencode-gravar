/**
 * GUI do opencode-gravar: botão de gravação de voz no composer.
 *
 * - Captura o microfone (getUserMedia) com supressão de ruído do Chromium,
 *   passa por um filtro passa-alta (remove ronco/vento) e, opcionalmente,
 *   passa-baixa; um gate adaptativo mede o piso de ruído e silencia o fundo
 *   entre as frases (só a sua voz fica).
 * - Envia blocos PCM16 (~4096 amostras) ao servidor via RPC, que escreve um
 *   WAV no workspace. Ao parar, o arquivo é fechado e o caminho aparece num
 *   toast.
 * - Processo main: libera a permissão `media` do Electron para o microfone.
 *
 * Este arquivo é o bundle CommonJS carregado pelo host (equivalente ao
 * `dist/gui-experimental.cjs` gerado por `npm run build:gui` no projeto de
 * voz). Escrito à mão porque este projeto não tem etapa de build.
 */
"use strict";
Object.defineProperties(exports, {
  __esModule: { value: true },
  [Symbol.toStringTag]: { value: "Module" },
});

const { Plugin, ComposerPill, Command } = require("@opencode/plugin/gui");
const { Rpc } = require("@opencode/plugin/rpc");
const { createSignal, createEffect } = require("solid-js");

// Espelho de `../rpc.js` (o bundle da GUI não importa arquivos do pacote).
const recordingIdInput = {
  type: "object",
  properties: { recordingId: { type: "string" } },
  required: ["recordingId"],
  additionalProperties: false,
};
const noSessionError = {
  type: "object",
  properties: { recordingId: { type: "string" } },
  required: ["recordingId"],
  additionalProperties: false,
};
const GravacaoVoz = Rpc.define({
  id: "gravar-voz",
  methods: {
    start: {
      input: {
        type: "object",
        properties: { sampleRate: { type: "number" } },
        required: ["sampleRate"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { recordingId: { type: "string" }, path: { type: "string" } },
        required: ["recordingId", "path"],
        additionalProperties: false,
      },
    },
    push: {
      input: {
        type: "object",
        properties: { recordingId: { type: "string" }, audioBase64: { type: "string" } },
        required: ["recordingId", "audioBase64"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { bytes: { type: "number" } },
        required: ["bytes"],
        additionalProperties: false,
      },
      errors: {
        no_session: noSessionError,
        too_large: {
          type: "object",
          properties: { maxBytes: { type: "number" } },
          required: ["maxBytes"],
          additionalProperties: false,
        },
      },
    },
    stop: {
      input: recordingIdInput,
      output: {
        type: "object",
        properties: {
          path: { type: "string" },
          durationSeconds: { type: "number" },
          bytes: { type: "number" },
        },
        required: ["path", "durationSeconds", "bytes"],
        additionalProperties: false,
      },
      errors: { no_session: noSessionError },
    },
    cancel: {
      input: recordingIdInput,
      output: {
        type: "object",
        properties: { removed: { type: "boolean" } },
        required: ["removed"],
        additionalProperties: false,
      },
    },
  },
  events: {},
});

const REC_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="4.6" fill="currentColor"/></svg>';

// Ícone do botão inline: tamanho explícito (sem isso o flex encolhe o SVG).
const INLINE_REC_ICON =
  '<svg width="16" height="16" viewBox="0 0 16 16" style="display:block;flex:none" aria-hidden="true"><circle cx="8" cy="8" r="4.4" fill="currentColor"/></svg>';

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function pcm16(samples) {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, Math.round(value * 32767), true);
  }
  return new Uint8Array(buffer);
}

function formatTime(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  return minutes + ":" + String(total % 60).padStart(2, "0");
}

function clampNumber(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

function errorText(error) {
  if (!error) return "Falha na gravação.";
  const e = error;
  if (e.name === "NotAllowedError") return "Permissão do microfone negada.";
  if (e.name === "NotFoundError") return "Nenhum microfone encontrado.";
  if (e.name === "NotReadableError") return "O microfone está em uso por outro aplicativo.";
  return e.message || String(error);
}

/**
 * Gate de voz adaptativo: estima o piso de ruído do ambiente e abre só
 * quando o nível passa dele, com histerese e hold para não picotar as
 * palavras. Entre frases, o ganho cai suavemente (release) até quase zero.
 */
function createGate(options) {
  const enabled = options.gate !== false;
  const openFactor = clampNumber(options.gateOpenFactor, 3.2, 1.2, 20);
  const closeFactor = clampNumber(options.gateCloseFactor, 1.8, 1.05, 10);
  const holdMs = clampNumber(options.gateHoldMs, 650, 0, 5000);
  const attackMs = clampNumber(options.gateAttackMs, 8, 1, 100);
  const releaseMs = clampNumber(options.gateReleaseMs, 120, 10, 2000);
  let floor = 0.004;
  let open = false;
  let holdLeft = 0;
  let gain = 0;
  return {
    process(input, sampleRate) {
      if (!enabled) return input;
      const samples = new Float32Array(input.length);
      samples.set(input);
      let sum = 0;
      for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
      const rms = Math.sqrt(sum / samples.length) || 1e-9;
      // Piso de ruído: desce rápido, sobe devagar e só com o gate fechado.
      if (rms < floor) floor += 0.08 * (rms - floor);
      else if (!open) floor += 0.0005 * (rms - floor);
      if (floor < 1e-6) floor = 1e-6;
      const blockMs = (samples.length / sampleRate) * 1000;
      if (rms > floor * openFactor) {
        open = true;
        holdLeft = Math.max(holdLeft, Math.round(holdMs / Math.max(1, blockMs)));
      } else if (rms < floor * closeFactor) {
        holdLeft -= 1;
        if (holdLeft <= 0) open = false;
      }
      const goal = open ? 1 : 0;
      const attackCoef = 1 - Math.exp(-1 / ((attackMs / 1000) * sampleRate));
      const releaseCoef = 1 - Math.exp(-1 / ((releaseMs / 1000) * sampleRate));
      for (let i = 0; i < samples.length; i += 1) {
        gain += (goal - gain) * (goal > gain ? attackCoef : releaseCoef);
        if (gain < 0.0005 && goal === 0) gain = 0;
        samples[i] *= gain;
      }
      return samples;
    },
  };
}

function windowSetup(ctx) {
  const options = ctx.options ?? {};
  const [phase, setPhase] = createSignal("idle"); // idle | recording | saving
  const [elapsed, setElapsed] = createSignal(0);
  const [inlineReady, setInlineReady] = createSignal(false);
  let current = null;
  let starting = false;
  let activeComposer = null;
  let activeDirectory = null;
  let activeSessionRef = null;
  let lastCapturedComposer = null;

  const rpc = () => ctx.client.rpc(GravacaoVoz);

  function audioConstraints() {
    const audio = {
      channelCount: 1,
      echoCancellation: options.echoCancellation !== false,
      noiseSuppression: options.noiseSuppression !== false,
      autoGainControl: options.autoGainControl !== false,
    };
    // Constraint opcional: o Chromium ignora se a versão não suportar.
    if (options.voiceIsolation !== false) audio.voiceIsolation = { ideal: true };
    return audio;
  }

  function cleanupAudio(s) {
    try { s.audio && s.audio.processor && s.audio.processor.disconnect(); } catch {}
    try { s.audio && s.audio.source && s.audio.source.disconnect(); } catch {}
    try { s.audio && s.audio.stream && s.audio.stream.getTracks().forEach((t) => t.stop()); } catch {}
    try { s.audio && s.audio.ctx && s.audio.ctx.close(); } catch {}
    s.audio = null;
  }

  function drain(s) {
    if (s.draining) return s.drainPromise || Promise.resolve();
    s.draining = true;
    const run = async () => {
      try {
        while (s.queue.length > 0) {
          const chunk = s.queue.shift();
          try {
            const result = await rpc().push({ recordingId: s.recordingId, audioBase64: chunk });
            s.dataBytes = result.bytes;
          } catch (error) {
            const message = String((error && error.message) || error || "");
            if (s.stopped) throw error;
            if (message.indexOf("too_large") >= 0 || message.indexOf("Limite de tamanho") >= 0) {
              fail(s, new Error("Limite de tamanho da gravação atingido."));
              return;
            }
            throw error;
          }
        }
      } catch (error) {
        if (!s.stopped) fail(s, error);
      } finally {
        s.draining = false;
        s.drainPromise = null;
      }
    };
    s.drainPromise = run();
    return s.drainPromise;
  }

  function fail(s, error) {
    if (s.stopped) return;
    s.stopped = true;
    s.queue.length = 0;
    if (s.timer) clearInterval(s.timer);
    s.timer = null;
    cleanupAudio(s);
    ctx.toast.show({ variant: "error", title: "Gravação interrompida", description: errorText(error) });
    if (current === s) current = null;
    setPhase("idle");
    setElapsed(0);
    void rpc().cancel({ recordingId: s.recordingId }).catch(() => {});
  }

  async function start() {
    if (starting) return;
    starting = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() });
      let audioCtx = null;
      try {
        audioCtx = new AudioContext();
        if (audioCtx.state === "suspended") {
          try { await audioCtx.resume(); } catch {}
        }
        const started = await rpc().start({ sampleRate: audioCtx.sampleRate });
        const liveComposer =
          (ctx.screen && ctx.screen.current && ctx.screen.current() && ctx.screen.current().composer) || activeComposer;
        const s = {
          recordingId: started.recordingId,
          path: started.path,
          composer: liveComposer,
          sampleRate: audioCtx.sampleRate,
          dataBytes: 0,
          queue: [],
          draining: false,
          drainPromise: null,
          stopped: false,
          audio: null,
          gate: createGate(options),
          timer: null,
          startedAt: Date.now(),
        };
        const source = audioCtx.createMediaStreamSource(stream);
        const highpass = audioCtx.createBiquadFilter();
        highpass.type = "highpass";
        highpass.frequency.value = clampNumber(options.highPassHz, 85, 20, 2000);
        highpass.Q.value = 0.7;
        source.connect(highpass);
        let tail = highpass;
        const lowPassHz = clampNumber(options.lowPassHz, 0, 0, 20000);
        if (lowPassHz > 0) {
          const lowpass = audioCtx.createBiquadFilter();
          lowpass.type = "lowpass";
          lowpass.frequency.value = lowPassHz;
          lowpass.Q.value = 0.7;
          tail.connect(lowpass);
          tail = lowpass;
        }
        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        const sink = audioCtx.createGain();
        sink.gain.value = 0;
        tail.connect(processor);
        processor.connect(sink);
        sink.connect(audioCtx.destination);
        s.audio = { ctx: audioCtx, stream, source, processor };
        processor.onaudioprocess = (event) => {
          if (s.stopped) return;
          const input = event.inputBuffer.getChannelData(0);
          const samples = s.gate ? s.gate.process(input, audioCtx.sampleRate) : input;
          s.queue.push(bytesToBase64(pcm16(samples)));
          void drain(s);
        };
        current = s;
        setPhase("recording");
        setElapsed(0);
        s.timer = setInterval(() => setElapsed((Date.now() - s.startedAt) / 1000), 250);
      } catch (error) {
        try { stream.getTracks().forEach((t) => t.stop()); } catch {}
        try { if (audioCtx) await audioCtx.close(); } catch {}
        throw error;
      }
    } catch (error) {
      ctx.toast.show({ variant: "error", title: "Não foi possível gravar", description: errorText(error) });
      setPhase("idle");
    } finally {
      starting = false;
    }
  }

  async function stop() {
    const s = current;
    if (!s) return;
    current = null;
    s.stopped = true;
    if (s.timer) clearInterval(s.timer);
    s.timer = null;
    setPhase("saving");
    cleanupAudio(s);
    try {
      while (s.queue.length > 0 || s.draining) await drain(s);
      const duration = s.dataBytes / (s.sampleRate * 2);
      if (duration < 0.6) {
        await rpc().cancel({ recordingId: s.recordingId });
        ctx.toast.show({ title: "Gravação descartada", description: "Muito curta para salvar." });
      } else {
        const result = await rpc().stop({ recordingId: s.recordingId });
        ctx.toast.show({
          variant: "success",
          title: "Gravação salva",
          description: result.path + " (" + formatTime(result.durationSeconds) + ")",
          duration: 8000,
        });
        // Escuta imediata: abre o WAV no preview do app (player de áudio).
        if (options.openPreview !== false && ctx.links && typeof ctx.links.open === "function") {
          try {
            ctx.links.open({ href: result.path, exact: true, background: true, session: activeSessionRef || undefined });
          } catch {}
        }
        // Leva a gravação para a conversa: insere um link para o WAV no
        // rascunho (o agente vê o caminho; o link abre o player ao enviar).
        let reference = result.path;
        const dir = activeDirectory;
        if (dir && reference.toLowerCase().indexOf(dir.toLowerCase()) === 0) {
          reference = reference.slice(dir.length).replace(/^[\\/]+/, "");
        }
        if (options.insertPath !== false && s.composer) {
          try {
            const name = reference.split(/[\\/]/).pop();
            const text = reference === result.path
              ? reference + " "
              : "[" + name + "](" + reference.replace(/\\/g, "/") + ") ";
            s.composer.insert(text);
          } catch {}
        }
        if (options.attachFile === true && s.composer && typeof s.composer.attach === "function") {
          try { s.composer.attach({ type: "file", path: reference }); } catch {}
        }
      }
    } catch (error) {
      ctx.toast.show({ variant: "error", title: "Falha ao salvar a gravação", description: errorText(error) });
      try { await rpc().cancel({ recordingId: s.recordingId }); } catch {}
    } finally {
      setPhase("idle");
      setElapsed(0);
    }
  }

  const toggle = () => {
    if (phase() === "idle") {
      if (!starting) void start();
    } else if (phase() === "recording") {
      void stop();
    }
  };

  ctx.add(ComposerPill, {
    id: "gravar",
    show: (input) => {
      if (input && input.screen && input.screen.composer) {
        activeComposer = input.screen.composer;
        if (lastCapturedComposer !== input.screen.composer) lastCapturedComposer = input.screen.composer;
      }
      if (input && input.session && input.session.directory) activeDirectory = input.session.directory;
      if (input && input.session) activeSessionRef = input.session;
      const runPill = () => {
        if (input && input.screen && input.screen.composer) activeComposer = input.screen.composer;
        toggle();
      };
      if (inlineReady()) return undefined;
      const ph = phase();
      if (ph === "recording") {
        return {
          icon: ctx.icons.rec,
          label: "● Gravando " + formatTime(elapsed()) + " (toque p/ parar)",
          tone: "danger",
          title: "Gravação de voz em andamento",
          run: runPill,
        };
      }
      if (ph === "saving") {
        return { icon: ctx.icons.rec, label: "Salvando…", title: "Salvando a gravação" };
      }
      return {
        icon: ctx.icons.rec,
        label: "Gravar voz",
        title: "Gravar voz para narração (salva em WAV)",
        run: runPill,
      };
    },
  });

  ctx.add(Command, () => ({
    id: "gravar",
    title: "Gravar voz (narração)",
    description: "Inicia/para a gravação do microfone e salva em WAV",
    keywords: "gravar voz audio microfone narracao",
    run: toggle,
  }));

  // --- Botão inline ao lado do enviar -------------------------------------
  function styleInlineButton(btn, submit) {
    btn.type = "button";
    btn.setAttribute("data-gravar", "1");
    btn.setAttribute("aria-label", "Gravar voz");
    btn.title = "Gravar voz (salva em WAV)";
    btn.innerHTML = INLINE_REC_ICON + "<span>REC</span>";
    const height = submit.getBoundingClientRect && submit.getBoundingClientRect().height;
    btn.style.cssText =
      "display:inline-flex;align-items:center;gap:4px;padding:0 8px;margin-right:6px;border-radius:10px;" +
      "border:1px solid transparent;background:transparent;color:inherit;font-size:12px;font-weight:600;cursor:pointer;flex:none;" +
      (height && height > 20 ? "height:" + height + "px;" : "height:36px;");
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggle();
    });
  }

  // Anti-loop: nunca escrever no DOM o mesmo valor (mutação dispara o
  // MutationObserver mesmo quando o valor é igual).
  let lastPaintKey = "";
  function paintInlineButtons() {
    if (typeof document === "undefined") return;
    const ph = phase();
    const labelText = ph === "recording" ? "● " + formatTime(elapsed()) : ph === "saving" ? "…" : "REC";
    const background = ph === "recording" ? "#dc2626" : "transparent";
    const color = ph === "recording" ? "#fff" : "inherit";
    const key = labelText + "|" + background + "|" + color;
    if (key === lastPaintKey) return;
    lastPaintKey = key;
    document.querySelectorAll('button[data-gravar="1"]').forEach((node) => {
      if (node.style.background !== background) node.style.background = background;
      if (node.style.color !== color) node.style.color = color;
      const label = node.querySelector("span");
      if (label && label.textContent !== labelText) label.textContent = labelText;
    });
  }

  let inlineDisabled = false;
  let lastEnsureAt = 0;
  let ensureRetry = null;
  const ourButtons = new WeakSet();
  const ownerToken = {};
  let ownsInline = true;
  if (typeof window !== "undefined") {
    if (window.__gravarInlineOwner) ownsInline = false;
    else window.__gravarInlineOwner = ownerToken;
  }
  const graceUntil = Date.now() + 5000;
  const insertionTimes = [];

  function disableInline() {
    inlineDisabled = true;
    if (observer) observer.disconnect();
    if (typeof document !== "undefined") {
      document.querySelectorAll('button[data-gravar="1"]').forEach((node) => node.remove());
    }
    setInlineReady(false);
  }

  function ensureInlineButtons() {
    if (inlineDisabled || typeof document === "undefined") return;
    if (!ownsInline) {
      if (!inlineReady()) setInlineReady(true);
      return;
    }
    const now = Date.now();
    if (now - lastEnsureAt < 300) {
      if (!ensureRetry) {
        ensureRetry = setTimeout(() => {
          ensureRetry = null;
          lastEnsureAt = 0;
          ensureInlineButtons();
        }, 350);
      }
      return;
    }
    lastEnsureAt = now;
    const allSubmits = Array.from(document.querySelectorAll('button[data-action="composer-submit"]'));
    const target =
      allSubmits.find((s) => {
        const r = s.getBoundingClientRect && s.getBoundingClientRect();
        return r && r.width > 0 && r.height > 0;
      }) || allSubmits[0];
    if (!target || !target.parentElement) return;
    const parent = target.parentElement;
    const existing = Array.from(document.querySelectorAll('button[data-gravar="1"]'));
    const mine = existing.find((b) => ourButtons.has(b));
    // Estável quando nada além de botões de outros plugins (ex.: o PT do
    // opencode-voice) está entre o meu botão e o enviar.
    let stable = false;
    if (mine && mine.parentElement === parent) {
      stable = true;
      let node = mine.nextSibling;
      while (node && node !== target) {
        if (node.nodeType !== 1 || !node.hasAttribute("data-voz-pt")) {
          stable = false;
          break;
        }
        node = node.nextSibling;
      }
    }
    let inserted = 0;
    if (stable) {
      existing.forEach((b) => {
        if (b !== mine) b.remove();
      });
    } else {
      existing.forEach((b) => b.remove());
      const btn = document.createElement("button");
      styleInlineButton(btn, target);
      // Ancora antes dos botões de outros plugins para não brigar com eles.
      let anchor = target;
      let previous = target.previousElementSibling;
      while (previous && (previous.hasAttribute("data-voz-pt") || previous.hasAttribute("data-gravar"))) {
        anchor = previous;
        previous = previous.previousElementSibling;
      }
      parent.insertBefore(btn, anchor);
      ourButtons.add(btn);
      inserted = 1;
      if (now > graceUntil) {
        insertionTimes.push(now);
        while (insertionTimes.length > 0 && now - insertionTimes[0] > 10000) insertionTimes.shift();
        if (insertionTimes.length > 60) disableInline();
      }
    }
    if (!inlineDisabled && !inlineReady()) setInlineReady(true);
    if (!inlineDisabled) {
      if (inserted > 0) lastPaintKey = "";
      paintInlineButtons();
    }
  }

  if (typeof createEffect === "function") {
    createEffect(() => {
      phase();
      elapsed();
      paintInlineButtons();
    });
  }

  let observer = null;
  if (ownsInline && typeof document !== "undefined" && typeof MutationObserver !== "undefined" && document.body) {
    let timer = null;
    observer = new MutationObserver((records) => {
      const relevant = records.some((record) => {
        const target = record.target;
        return !(typeof target.closest === "function" && target.closest('[data-gravar="1"]'));
      });
      if (!relevant || inlineDisabled) return;
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        try {
          ensureInlineButtons();
        } catch {}
      }, 200);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    ensureInlineButtons();
  } else if (!ownsInline) {
    setInlineReady(true);
  }

  return () => {
    if (observer) observer.disconnect();
    if (ensureRetry) clearTimeout(ensureRetry);
    if (typeof window !== "undefined") {
      if (window.__gravarInlineOwner === ownerToken) delete window.__gravarInlineOwner;
    }
    if (ownsInline && typeof document !== "undefined") {
      document.querySelectorAll('button[data-gravar="1"]').forEach((node) => node.remove());
    }
    if (current) void stop();
  };
}

function mainSetup(ctx) {
  const attach = (win) => {
    try {
      const ses = win.webContents.session;
      const previous = typeof ses.getPermissionRequestHandler === "function" ? ses.getPermissionRequestHandler() : undefined;
      ses.setPermissionRequestHandler((webContents, permission, callback) => {
        if (permission === "media") return callback(true);
        if (previous) return previous(webContents, permission, callback);
        return callback(false);
      });
    } catch {
      // Sem permissão programável: o getUserMedia mostra o erro na janela.
    }
  };
  ctx.windows.list().forEach(attach);
  ctx.windows.on("open", attach);
}

exports.default = Plugin.define({
  icons: { rec: REC_ICON },
  i18n: {
    en: { record: "Record voice (narration)" },
    "pt-BR": { record: "Gravar voz (narração)" },
  },
  setup: windowSetup,
  main: mainSetup,
});
