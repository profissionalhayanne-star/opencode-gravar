/**
 * opencode-gravar — gravação de voz no composer do OpenCode para narração
 * de vídeos.
 *
 * A GUI captura o microfone (com supressão de ruído, filtros e gate de voz),
 * converte para PCM16 e empurra blocos via RPC. Este lado do servidor
 * escreve um WAV mono 16-bit direto no disco do workspace:
 *
 *   start  -> cria <outputDir>/<prefixo>-AAAAMMDD-HHmmss.wav (cabeçalho provisório)
 *   push   -> acrescenta os bytes PCM16 recebidos
 *   stop   -> corrige os tamanhos do cabeçalho RIFF e fecha
 *   cancel -> fecha e apaga o arquivo (gravação descartada)
 *
 * Também expõe a tool `narracao_listar_gravacoes` para o agente achar os
 * arquivos gravados ao montar a narração de um vídeo.
 */
import { Plugin } from '@opencode/plugin'
import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { GravacaoVoz } from './rpc.js'

const DEFAULTS = {
  outputDir: 'gravacoes',
  filePrefix: 'voz',
  maxBytes: 500 * 1024 * 1024, // ~500 MB de PCM16 (várias horas)
}

function normalizeOptions(options) {
  const o = options ?? {}
  const str = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null)
  const num = (value, fallback) => (Number.isFinite(value) && value > 0 ? value : fallback)
  return {
    outputDir: str(o.outputDir) ?? DEFAULTS.outputDir,
    filePrefix: str(o.filePrefix) ?? DEFAULTS.filePrefix,
    maxBytes: num(o.maxBytes, DEFAULTS.maxBytes),
  }
}

/** Cabeçalho WAV canônico (44 bytes) para PCM16. */
function wavHeader(dataBytes, sampleRate, channels = 1, bitsPerSample = 16) {
  const blockAlign = (channels * bitsPerSample) / 8
  const byteRate = sampleRate * blockAlign
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + dataBytes, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(byteRate, 28)
  header.writeUInt16LE(blockAlign, 32)
  header.writeUInt16LE(bitsPerSample, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(dataBytes, 40)
  return header
}

function localStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  )
}

export default Plugin.define({
  id: 'gravar-voz',
  async setup(ctx) {
    const config = normalizeOptions(ctx.options)
    /** @type {Map<string, {handle: any, file: string, sampleRate: number, dataBytes: number, startedAt: number}>} */
    const active = new Map()

    const outputRoot = () =>
      path.isAbsolute(config.outputDir)
        ? config.outputDir
        : path.join(ctx.location?.directory ?? process.cwd(), config.outputDir)

    async function uniquePath(prefix) {
      const dir = outputRoot()
      const base = `${prefix}-${localStamp()}`
      let file = path.join(dir, `${base}.wav`)
      for (let n = 2; ; n += 1) {
        const exists = await stat(file).then(() => true, () => false)
        if (!exists) return file
        file = path.join(dir, `${base}-${n}.wav`)
      }
    }

    const registration = await ctx.rpc.register(GravacaoVoz, {
      start: async (input) => {
        const sampleRate = Math.round(Number(input?.sampleRate) || 48000)
        if (sampleRate < 8000 || sampleRate > 192000) {
          throw new Error(`Taxa de amostragem inválida: ${input?.sampleRate}`)
        }
        await mkdir(outputRoot(), { recursive: true })
        const file = await uniquePath(config.filePrefix)
        const handle = await open(file, 'w')
        await handle.write(wavHeader(0, sampleRate))
        const recordingId = randomUUID()
        active.set(recordingId, { handle, file, sampleRate, dataBytes: 0, startedAt: Date.now() })
        return { recordingId, path: file }
      },

      push: async (input, context) => {
        const rec = active.get(input.recordingId)
        if (!rec) {
          return context.error('no_session', 'Gravação não encontrada (expirada ou já finalizada).', {
            recordingId: input.recordingId,
          })
        }
        const buffer = Buffer.from(input.audioBase64 ?? '', 'base64')
        const usable = buffer.length - (buffer.length % 2) // PCM16: bytes pares
        if (usable === 0) return { bytes: rec.dataBytes }
        if (rec.dataBytes + usable > config.maxBytes) {
          return context.error('too_large', 'Limite de tamanho da gravação atingido.', { maxBytes: config.maxBytes })
        }
        await rec.handle.write(buffer.subarray(0, usable))
        rec.dataBytes += usable
        return { bytes: rec.dataBytes }
      },

      stop: async (input, context) => {
        const rec = active.get(input.recordingId)
        if (!rec) {
          return context.error('no_session', 'Gravação não encontrada (expirada ou já finalizada).', {
            recordingId: input.recordingId,
          })
        }
        active.delete(input.recordingId)
        try {
          const header = wavHeader(rec.dataBytes, rec.sampleRate)
          await rec.handle.write(header, 0, header.length, 0)
        } finally {
          await rec.handle.close()
        }
        return {
          path: rec.file,
          durationSeconds: rec.dataBytes / (rec.sampleRate * 2),
          bytes: rec.dataBytes,
        }
      },

      cancel: async (input) => {
        const rec = active.get(input.recordingId)
        if (!rec) return { removed: false }
        active.delete(input.recordingId)
        try {
          await rec.handle.close()
        } catch {
          // já fechado
        }
        try {
          await unlink(rec.file)
        } catch {
          // arquivo já removido
        }
        return { removed: true }
      },
    })

    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: 'narracao',
        description: 'Gravações de voz locais (WAV) para narração de vídeos.',
      })
      editor.add({
        name: 'listar_gravacoes',
        description:
          'Lista os arquivos de gravação de voz (.wav) salvos na pasta de gravações do workspace, ' +
          'do mais recente para o mais antigo, com tamanho e data de modificação.',
        input: { type: 'object', properties: {}, required: [], additionalProperties: false },
        options: { namespace: 'narracao' },
        execute: async () => {
          const dir = outputRoot()
          const entries = await readdir(dir).catch(() => [])
          const files = []
          for (const name of entries) {
            if (!name.toLowerCase().endsWith('.wav')) continue
            const info = await stat(path.join(dir, name)).catch(() => null)
            if (info) files.push({ name, size: info.size, modified: info.mtime.toISOString() })
          }
          files.sort((a, b) => b.modified.localeCompare(a.modified))
          if (files.length === 0) return { content: `Nenhuma gravação encontrada em ${dir}` }
          return {
            content: files
              .map((f) => `${path.join(dir, f.name)} (${(f.size / 1048576).toFixed(2)} MB, ${f.modified})`)
              .join('\n'),
          }
        },
      })
    })

    return async () => {
      await registration.dispose()
      for (const rec of active.values()) {
        try {
          await rec.handle.close()
        } catch {
          // ignore
        }
      }
      active.clear()
    }
  },
})
